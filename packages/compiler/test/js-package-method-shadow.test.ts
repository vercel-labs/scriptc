import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../src/index.js";

/* An own-property method shadow installed in a constructor wins at run time:
 * Node calls the instance's function, not the prototype's. Classes from an
 * unchecked JavaScript npm package are outside the native-call proof, but a
 * write onto one of their instances still replaces the method the compiled
 * call must reach (rxjs's `OperatorSubscriber` installs `_next` this way, and
 * `Subscriber.prototype.next` calls it). */
const repoRoot = join(import.meta.dirname, "../..");
const dir = join(repoRoot, "node_modules/.cache/scriptc-tests/js-package-method-shadow");

function project(): string {
  const root = join(dir, "case");
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, "node_modules/shadowlib"), { recursive: true });
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "case", private: true, type: "module" }),
  );
  writeFileSync(
    join(root, "node_modules/shadowlib/package.json"),
    JSON.stringify({
      name: "shadowlib",
      version: "1.0.0",
      type: "module",
      main: "index.js",
      exports: { ".": "./index.js" },
      types: "./index.d.ts",
    }),
  );
  writeFileSync(
    join(root, "node_modules/shadowlib/index.js"),
    `export class Base {\n  next(v) { this._next(v); }\n  _next(v) { console.log("PROTO", v); }\n}\nexport class Shadowed extends Base {\n  constructor(onNext) {\n    super();\n    if (onNext) { onNext.tag = "own"; this._next = onNext; }\n  }\n}\n`,
  );
  writeFileSync(
    join(root, "node_modules/shadowlib/index.d.ts"),
    `export declare class Base {\n  next(v: string): void;\n  _next(v: string): void;\n}\nexport declare class Shadowed extends Base {\n  constructor(onNext: ((v: string) => void) | undefined);\n}\n`,
  );
  const entry = join(root, "main.ts");
  writeFileSync(
    entry,
    `import { Shadowed } from "shadowlib";\nconst s = new Shadowed((v: string) => console.log("OWN", v));\nconsole.log("readback tag:", (s as any)._next.tag);\ns.next("hello");\n`,
  );
  return entry;
}

test("an npm package class's own-property method shadow dispatches like Node", async () => {
  const entry = project();
  const result = await compile(entry, {
    outDir: join(dir, "out"),
    outPath: join(dir, "out/main"),
    backend: "llvm",
    optimization: "dev",
    sanitize: process.env["SCRIPTC_SAN"] === "1",
  });
  if (!result.ok)
    throw new Error(result.diagnostics.map((item) => `${item.code}: ${item.message}`).join("\n"));
  const stdout = execFileSync(result.binaryPath, { encoding: "utf8", timeout: 120_000 });
  // Node prints the same two lines: the shadow is installed and the call
  // through the base method reaches it.
  expect(stdout).toBe("readback tag: own\nOWN hello\n");
}, 600_000);

/** The same package, but its declaration file does not name the inherited
 * method: the subclass adds an instance field and shadows the method it
 * inherits, which only the JavaScript base declares. */
function inheritedProject(): string {
  const root = join(dir, "inherited");
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, "node_modules/shadowlib"), { recursive: true });
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "case", private: true, type: "module" }),
  );
  writeFileSync(
    join(root, "node_modules/shadowlib/package.json"),
    JSON.stringify({
      name: "shadowlib",
      version: "1.0.0",
      type: "module",
      main: "index.js",
      exports: { ".": "./index.js" },
      types: "./index.d.ts",
    }),
  );
  writeFileSync(
    join(root, "node_modules/shadowlib/index.js"),
    `export class Base {\n  next(v) { this._next(v); }\n  _next(v) { console.log("PROTO", v); }\n}\nexport class Shadowed extends Base {\n  constructor(onNext) {\n    super();\n    this.tag = "own-field";\n    if (onNext) { onNext.tag = "own"; this._next = onNext; }\n  }\n}\n`,
  );
  writeFileSync(
    join(root, "node_modules/shadowlib/index.d.ts"),
    `export declare class Base {\n  next(v: string): void;\n}\nexport declare class Shadowed extends Base {\n  constructor(onNext: ((v: string) => void) | undefined);\n  tag: string;\n}\n`,
  );
  const entry = join(root, "main.ts");
  writeFileSync(
    entry,
    `import { Shadowed } from "shadowlib";\nconst s = new Shadowed((v: string) => console.log("OWN", v));\nconsole.log("readback tag:", (s as any)._next.tag, s.tag);\ns.next("hello");\n`,
  );
  return entry;
}

test("a subclass that shadows an inherited package method dispatches like Node", async () => {
  const entry = inheritedProject();
  const result = await compile(entry, {
    outDir: join(dir, "out-inherited"),
    outPath: join(dir, "out-inherited/main"),
    backend: "llvm",
    optimization: "dev",
    sanitize: process.env["SCRIPTC_SAN"] === "1",
  });
  if (!result.ok)
    throw new Error(result.diagnostics.map((item) => `${item.code}: ${item.message}`).join("\n"));
  const stdout = execFileSync(result.binaryPath, { encoding: "utf8", timeout: 120_000 });
  // Node prints own/own-field for the readback and OWN hello through the base.
  expect(stdout).toBe("readback tag: own own-field\nOWN hello\n");
}, 600_000);

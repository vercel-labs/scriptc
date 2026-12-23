/* A subclass that calls an inherited package method hands its instance to that
 * package, and the package's method writes through `this` with a key only the
 * runtime knows. No argument carries the instance, so the escape census has to
 * read the implicit receiver: without it the subclass keeps its direct method
 * calls and skips the wrapper the package installed. This checks the guard the
 * marked family keeps, on a call with no arguments at all.
 *
 * The base constructor is the other route: it runs on the derived `this` and
 * writes the same way, so the subclass escapes even when it never calls a
 * package method, whether it spells `super(...)` out or leaves the implicit
 * base-constructor call a derived class with no constructor makes. */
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

/* A base class whose constructor alone installs the wrapper: the subclass
 * hands it nothing but itself, and its methods are replaced at construction. */
const CONSTRUCTOR_PACKAGE = {
  "package.json": JSON.stringify({
    name: "stub-guard",
    version: "1.0.0",
    main: "index.js",
    types: "index.d.ts",
    type: "module",
  }),
  "index.d.ts": `export declare class GuardBase {
  guard(): void;
}
`,
  "index.js": `export class GuardBase {
  constructor() {
    const key = process.env["GUARD_KEY"] ?? "run";
    this[key] = function () {
      return "denied";
    };
  }
}
`,
};

async function compileProgram(
  main: string,
  packages: Record<string, Record<string, string>> = { "stub-auth": PACKAGE },
): Promise<IrModule> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "scriptc-package-receiver-")));
  dirs.push(dir);
  for (const [name, files] of Object.entries(packages)) {
    const packageDir = join(dir, "node_modules", name);
    await mkdir(packageDir, { recursive: true });
    for (const [file, text] of Object.entries(files)) await writeFile(join(packageDir, file), text);
  }
  await writeFile(join(dir, "main.ts"), main);
  const outPath = join(dir, "main.ir.json");
  const result = await compile(join(dir, "main.ts"), { outDir: dir, outPath, outputKind: "ir" });
  if (!result.ok) throw new Error(result.diagnostics.map((d) => d.message).join("\n"));
  return deserializeModule(await readFile(outPath, "utf8"));
}

const guardCount = (mod: IrModule): number =>
  mod.functions.filter((fn) => fn.name.startsWith("%class.methodsIntact:")).length;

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
  expect(guardCount(mod)).toBeGreaterThan(0);
});

const IMPLICIT_BASE_MAIN = `import { GuardBase } from "stub-guard";

class App extends GuardBase {
  run(): string {
    return "allowed";
  }
}

console.log(new App().run());
`;

test("an implicit base-constructor call marks the subclass escaping", async () => {
  // `App` declares no constructor, so the compiler emits the base-constructor
  // call: the package's constructor runs on the `App` instance and installs a
  // replacement of `run`, which a direct call would bypass.
  const mod = await compileProgram(IMPLICIT_BASE_MAIN, { "stub-guard": CONSTRUCTOR_PACKAGE });
  expect(guardCount(mod)).toBeGreaterThan(0);
});

const EXPLICIT_BASE_MAIN = `import { GuardBase } from "stub-guard";

class App extends GuardBase {
  constructor() {
    super();
  }

  run(): string {
    return "allowed";
  }
}

console.log(new App().run());
`;

test("an explicit super call marks the subclass escaping", async () => {
  const mod = await compileProgram(EXPLICIT_BASE_MAIN, { "stub-guard": CONSTRUCTOR_PACKAGE });
  expect(guardCount(mod)).toBeGreaterThan(0);
});

const ALIAS_BASE_MAIN = `import { GuardBase } from "stub-guard";

const Base = GuardBase;

class App extends Base {
  run(): string {
    return "allowed";
  }
}

console.log(new App().run());
`;

test("a local const alias of a package class still marks the subclass escaping", async () => {
  // `const Base = GuardBase` names the same constructor, so `new App()` still
  // runs the package's constructor on the instance and installs its
  // replacement of `run` through a computed key.
  const mod = await compileProgram(ALIAS_BASE_MAIN, { "stub-guard": CONSTRUCTOR_PACKAGE });
  expect(guardCount(mod)).toBeGreaterThan(0);
});

const LOCAL_BASE_MAIN = `class LocalBase {
  run(): string {
    return "base";
  }
}

const Base = LocalBase;

class App extends Base {
  run(): string {
    return "allowed";
  }
}

console.log(new App().run());
`;

test("a local const alias of a class of this program keeps its direct calls", async () => {
  // The base is this program's own class, so its code is compiled here: the
  // alias names no package, and the subclass needs no guard.
  const mod = await compileProgram(LOCAL_BASE_MAIN);
  expect(guardCount(mod)).toBe(0);
});

const DESTRUCTURED_BASE_MAIN = `import * as guard from "stub-guard";

const { GuardBase: Base } = guard;

class App extends Base {
  run(): string {
    return "allowed";
  }
}

console.log(new App().run());
`;

test("a destructured alias of a package class still marks the subclass escaping", async () => {
  // `const { GuardBase: Base } = guard` binds the namespace's own export, so
  // the base is the package's constructor even though no `const` the walk
  // follows by name names it: `new App()` runs that constructor on the
  // instance, which installs a replacement of `run` through a computed key.
  const mod = await compileProgram(DESTRUCTURED_BASE_MAIN, { "stub-guard": CONSTRUCTOR_PACKAGE });
  expect(guardCount(mod)).toBeGreaterThan(0);
});

const LOCAL_DESTRUCTURED_MAIN = `class LocalBase {
  run(): string {
    return "base";
  }
}

const { Base } = { Base: LocalBase };

class App extends Base {
  run(): string {
    return "allowed";
  }
}

console.log(new App().run());
`;

test("a destructured alias of a class of this program keeps its direct calls", async () => {
  // The pattern reads a property this program's own object literal holds, so
  // the walk still reaches the local class and the subclass needs no guard.
  const mod = await compileProgram(LOCAL_DESTRUCTURED_MAIN);
  expect(guardCount(mod)).toBe(0);
});

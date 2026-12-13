/* Island code constructs a class the program passes in: the host registers
 * every boxed class value with the island runtime (method table + a
 * constructor helper), so `new C(...)` inside the island builds the
 * program's instance exactly as Node does. Needs a libnode pack in
 * SCRIPTC_LIBNODE (libnode.ts), which is required in the Linux x64 lanes. */
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { beforeAll, describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { libnodePack } from "./libnode.js";

const execFileAsync = promisify(execFile);
const sanitize = process.env["SCRIPTC_SAN"] === "1";
const pack = libnodePack();
const skip = pack === null;

const program = `"use strict";
const { make } = require("island-ctor-pkg");
class A {
  constructor(n) {
    this.v = n;
  }
}
const a = make(A);
console.log("made", a.v, a instanceof A);
`;

const packageMain = `"use strict";
// A computed require keeps this package outside the native subset, so it
// runs in a Node island.
const name = "./impl.cjs";
const impl = require(name);
exports.make = function (C) {
  return impl.build(C);
};
exports.tamper = function (C) {
  return impl.tamper(C);
};
`;

const packageImpl = `"use strict";
exports.build = function (C) {
  return new C(7);
};
exports.tamper = function (C) {
  try {
    Object.defineProperty(C, Symbol.hasInstance, { value: () => false });
    return "defined";
  } catch (e) {
    return "threw " + e.message;
  }
};
`;

/* The same crossing with a class that defines its own instance test: the
 * island representative would carry the bridge's Symbol.hasInstance instead,
 * so the compiler refuses the crossing by name. */
const hookedProgram = `"use strict";
const { make } = require("island-ctor-pkg");
class A {
  constructor(n) {
    this.v = n;
  }
  static [Symbol.hasInstance](value) {
    return false;
  }
}
const a = make(A);
console.log("made", a.v, a instanceof A);
`;

/* An inherited hook is the same hazard: the subclass's representative would
 * carry the bridge's check while the base class's hook should answer. */
const inheritedHookProgram = `"use strict";
const { make } = require("island-ctor-pkg");
class Base {
  static [Symbol.hasInstance](value) {
    return false;
  }
}
class A extends Base {
  constructor(n) {
    super();
    this.v = n;
  }
}
const a = make(A);
console.log("made", a.v, a instanceof A);
`;

/* Evaluating Symbol.hasInstance makes the runtime read a class's instance
 * test when the class registers. A class that only defines members of its
 * own (a static method here) inherits Function.prototype's, which is no
 * hook: it crosses exactly as the plain program's does. */
const readInstanceTestProgram = `"use strict";
const { make } = require("island-ctor-pkg");
console.log("sym", typeof Symbol.hasInstance);
class A {
  constructor(n) {
    this.v = n;
  }
  static tag() {
    return "t";
  }
}
const a = make(A);
console.log("made", a.v, a instanceof A, A.tag());
`;

/* A hook added to the class value after the class statement is invisible to
 * the compiler, so the crossing is refused when the class registers. */
const definedHookProgram = `"use strict";
const { make } = require("island-ctor-pkg");
class A {
  constructor(n) {
    this.v = n;
  }
}
Object.defineProperty(A, Symbol.hasInstance, { value: () => false });
const a = make(A);
console.log("made", a.v, a instanceof A);
`;

/* An accessor answers whatever its getter returns when it is read: here
 * undefined while the class registers, a denying function afterwards. A
 * read cannot see that hook, so the crossing is refused on the entry
 * itself — the island representative would answer by the hierarchy while
 * the class denies it. */
/* The main-thread half of the crossing/define race: the class is passed to
 * island code (its registration runs at the class statement), and ISLAND code
 * then defines Symbol.hasInstance on it. The definition is refused by name —
 * the representative already answers instanceof for that class. Node, with
 * the same package as a plain module, lets the definition through. */
const islandDefineProgram = `"use strict";
const { tamper } = require("island-ctor-pkg");
class A {
  constructor(n) {
    this.v = n;
  }
}
console.log("out", tamper(A));
`;

const accessorLaterProgram = `"use strict";
const { make } = require("island-ctor-pkg");
class A {
  constructor(n) {
    this.v = n;
  }
}
let hook;
Object.defineProperty(A, Symbol.hasInstance, {
  configurable: true,
  get() {
    return hook;
  },
});
const a = make(A);
hook = () => false;
console.log("made", a.v, a instanceof A);
`;

/* A getter that throws is refused the same way and its throw does not
 * escape the registration check. */
const accessorThrowsProgram = `"use strict";
const { make } = require("island-ctor-pkg");
class A {
  constructor(n) {
    this.v = n;
  }
}
Object.defineProperty(A, Symbol.hasInstance, {
  configurable: true,
  get() {
    throw new Error("boom");
  },
});
const a = make(A);
console.log("made", a.v);
`;

let dir = "";

beforeAll(() => {
  if (skip) return;
  dir = mkdtempSync(join(tmpdir(), "scriptc-island-class-construct-"));
  mkdirSync(join(dir, "node_modules/island-ctor-pkg"), { recursive: true });
  writeFileSync(join(dir, "package.json"), '{"type":"commonjs"}\n');
  writeFileSync(join(dir, "main.js"), program);
  writeFileSync(join(dir, "hook.js"), hookedProgram);
  writeFileSync(join(dir, "defined-hook.js"), definedHookProgram);
  writeFileSync(join(dir, "accessor-later.js"), accessorLaterProgram);
  writeFileSync(join(dir, "island-define.js"), islandDefineProgram);
  writeFileSync(join(dir, "accessor-throws.js"), accessorThrowsProgram);
  writeFileSync(join(dir, "inherited-hook.js"), inheritedHookProgram);
  writeFileSync(join(dir, "read-instance-test.js"), readInstanceTestProgram);
  writeFileSync(
    join(dir, "node_modules/island-ctor-pkg/package.json"),
    '{"name":"island-ctor-pkg","version":"1.0.0","main":"index.js"}\n',
  );
  writeFileSync(join(dir, "node_modules/island-ctor-pkg/index.js"), packageMain);
  writeFileSync(join(dir, "node_modules/island-ctor-pkg/impl.cjs"), packageImpl);
});

describe("island code constructs a class the program passes in", () => {
  test.skipIf(skip)("matches Node", async () => {
    const node = await execFileAsync(process.execPath, [join(dir, "main.js")], {
      encoding: "utf8",
      cwd: dir,
    });
    const result = await compile(join(dir, "main.js"), {
      outDir: join(dir, "out"),
      outPath: join(dir, "out/main"),
      sanitize,
      libnode: pack!,
    });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const native = await execFileAsync(result.binaryPath, [], { encoding: "utf8", cwd: dir });
    expect(native.stdout).toBe(node.stdout);
    expect(native.stdout).toBe("made 7 true\n");
  });

  test.skipIf(skip)(
    "an ordinary class crosses after its inherited instance test is read",
    async () => {
      const node = await execFileAsync(process.execPath, [join(dir, "read-instance-test.js")], {
        encoding: "utf8",
        cwd: dir,
      });
      const result = await compile(join(dir, "read-instance-test.js"), {
        outDir: join(dir, "out-read"),
        outPath: join(dir, "out-read/main"),
        sanitize,
        libnode: pack!,
      });
      if (!result.ok)
        throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
      const native = await execFileAsync(result.binaryPath, [], { encoding: "utf8", cwd: dir });
      expect(native.stdout).toBe(node.stdout);
      expect(native.stdout).toBe("sym symbol\nmade 7 true t\n");
    },
  );

  test.skipIf(skip)("refuses a class whose Symbol.hasInstance hook would be replaced", async () => {
    const result = await compile(join(dir, "hook.js"), {
      outDir: join(dir, "out-hook"),
      outPath: join(dir, "out-hook/main"),
      sanitize,
      libnode: pack!,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.diagnostics.map((d) => d.message).join("\n")).toContain(
      "Symbol.hasInstance hook that crosses into a Node island",
    );
  });

  test.skipIf(skip)("refuses a subclass that inherits the hook", async () => {
    const result = await compile(join(dir, "inherited-hook.js"), {
      outDir: join(dir, "out-inherited"),
      outPath: join(dir, "out-inherited/main"),
      sanitize,
      libnode: pack!,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.diagnostics.map((d) => d.message).join("\n")).toContain(
      "Symbol.hasInstance hook that crosses into a Node island",
    );
  });

  test.skipIf(skip)("refuses a hook added to the class value before it crosses", async () => {
    const result = await compile(join(dir, "defined-hook.js"), {
      outDir: join(dir, "out-defined"),
      outPath: join(dir, "out-defined/main"),
      sanitize,
      libnode: pack!,
    });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    await expect(
      execFileAsync(result.binaryPath, [], { encoding: "utf8", cwd: dir }),
    ).rejects.toMatchObject({
      stderr: expect.stringContaining(
        "scriptc: a class with a Symbol.hasInstance hook cannot cross into a Node island",
      ),
    });
  });

  /* A read cannot see an accessor hook (it answers undefined while the class
   * registers), so the entry itself is what refuses the crossing. Node runs
   * the same program and the hook denies the instance afterwards. */
  test.skipIf(skip)("refuses an accessor hook that only answers later", async () => {
    const node = await execFileAsync(process.execPath, [join(dir, "accessor-later.js")], {
      encoding: "utf8",
      cwd: dir,
    });
    expect(node.stdout).toBe("made 7 false\n");
    const result = await compile(join(dir, "accessor-later.js"), {
      outDir: join(dir, "out-accessor-later"),
      outPath: join(dir, "out-accessor-later/main"),
      sanitize,
      libnode: pack!,
    });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    await expect(
      execFileAsync(result.binaryPath, [], { encoding: "utf8", cwd: dir }),
    ).rejects.toMatchObject({
      stderr: expect.stringContaining(
        "scriptc: a class with a Symbol.hasInstance hook cannot cross into a Node island",
      ),
    });
  });

  test.skipIf(skip)("refuses an accessor hook whose getter throws", async () => {
    const result = await compile(join(dir, "accessor-throws.js"), {
      outDir: join(dir, "out-accessor-throws"),
      outPath: join(dir, "out-accessor-throws/main"),
      sanitize,
      libnode: pack!,
    });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    await expect(
      execFileAsync(result.binaryPath, [], { encoding: "utf8", cwd: dir }),
    ).rejects.toMatchObject({
      stderr: expect.stringContaining(
        "scriptc: a class with a Symbol.hasInstance hook cannot cross into a Node island",
      ),
    });
  });

  /* A class the island holds cannot gain a Symbol.hasInstance hook: the
   * definition is refused by name (Node would accept it on a plain module). */
  test.skipIf(skip)("refuses a hook the island defines on a class it received", async () => {
    const result = await compile(join(dir, "island-define.js"), {
      outDir: join(dir, "out-island-define"),
      outPath: join(dir, "out-island-define/main"),
      sanitize,
      libnode: pack!,
    });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const native = await execFileAsync(result.binaryPath, [], { encoding: "utf8", cwd: dir });
    /* The representative's slot is non-configurable in Node, so island code
     * cannot replace it: Node refuses the definition before anything else
     * runs. Node's own message is the refusal here. */
    expect(native.stdout).toContain("threw Cannot redefine property: Symbol(Symbol.hasInstance)");
  });

  test.skipIf(skip)("cleans up", () => {
    rmSync(dir, { recursive: true, force: true });
  });
});

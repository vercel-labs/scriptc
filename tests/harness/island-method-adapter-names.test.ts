/* The island method table builds an exact-return adapter for a method whose
 * return type is a class instance (`read(): Inner`), while a method the
 * source names `read.exact` needs its own plain adapter. The exact form's
 * helper name used to be the plain name plus a `.exact` suffix, which a
 * source method can spell: `read`'s adapter and the `read.exact` method's
 * adapter shared one lifted function whose body and signature belonged to
 * one of them (an internal compiler error once both were requested). The
 * exact form now carries a prefix no source name can produce. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { libnodePack } from "./libnode.js";

const pack = libnodePack();
const skip = pack === null;
const scratch = mkdtempSync(join(tmpdir(), "scriptc-method-adapter-names-"));

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const MAIN = `import { requireModule } from "@scriptc/node";
import { Box } from "./tally.ts";
const plugin = requireModule("./plugin.mjs");
const box = new Box();
const held = box["read.exact"];
console.log("held", held.call(box));
console.log("island", plugin.probe(box));
`;

const TALLY = `class Inner {
  tag: string = "inner";
}
export class Box {
  get #secret(): string {
    return "secret";
  }
  read(): Inner {
    void this.#secret;
    return new Inner();
  }
  "read.exact"(): string {
    return "dotted-" + this.#secret;
  }
}
`;

const PLUGIN = `import { Box } from "./tally.ts";
export function probe(o) {
  return o["read.exact"]();
}
`;

describe("island method adapter names", () => {
  test.skipIf(skip)(
    "a method named read.exact and read's exact adapter stay distinct",
    async () => {
      const dir = join(scratch, "program");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "main.mjs"), MAIN);
      writeFileSync(join(dir, "tally.ts"), TALLY);
      writeFileSync(join(dir, "plugin.mjs"), PLUGIN);
      const result = await compile(join(dir, "main.mjs"), {
        outputKind: "ir",
        outPath: join(dir, "program.ir.json"),
        outDir: dir,
        backend: "llvm",
        libnode: pack!,
      });
      if (!result.ok)
        throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
      const module = JSON.parse(readFileSync(result.artifact.path, "utf8")) as {
        functions: { name: string; displayName?: string; returnType: { kind: string } }[];
      };
      const helpers = module.functions.filter((fn) => fn.name.includes("%method.value:"));
      const plainDotted = helpers.find(
        (fn) => fn.displayName === "read.exact" && fn.returnType.kind === "string",
      );
      const exactRead = helpers.find(
        (fn) =>
          fn.name.startsWith("%method.value:exact:") &&
          fn.displayName === "read" &&
          fn.returnType.kind === "dyn",
      );
      expect(plainDotted).toBeDefined();
      expect(exactRead).toBeDefined();
      expect(plainDotted!.name).not.toBe(exactRead!.name);
    },
  );
});

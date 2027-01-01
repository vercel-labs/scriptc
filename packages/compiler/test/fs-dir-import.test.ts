// @scriptc/fs-dir is internal to scriptc: a compiled program lowers its four
// calls to the runtime's descriptor-relative operations, and the module's
// JavaScript body never runs. This checks the recognizer that decides which
// callee is which member, since a misread there lowers the wrong call.

import { expect, test } from "vitest";
import * as ad from "../src/frontend/ts7/adapter.js";
import { fsDirCalleeOf } from "../src/frontend/fs-dir-import.js";
import { buildTwoWorlds, type TwoWorlds } from "./ts7/harness.js";

/** Every call expression of the program, in source order. */
function calls(world: TwoWorlds, file: string): any[] {
  const source = world.p7.getSourceFile(`${world.dir}/${file}`)!;
  const found: any[] = [];
  ad.walkPreorder(source, (node: any) => {
    if (ad.isCallExpression(node)) found.push(node);
    return undefined;
  });
  return found;
}

test("the recognizer names each @scriptc/fs-dir member, imported or through a namespace", () => {
  const world = buildTwoWorlds({
    "use.ts": [
      'import { openDirNoFollow, openChild as openIn, names } from "@scriptc/fs-dir";',
      'import * as fsDir from "@scriptc/fs-dir";',
      'const dir = openDirNoFollow("/tmp");',
      'const child = openIn(dir, "a.txt", 0);',
      "const listed = names(dir);",
      'const kind = fsDir.childKind(dir, "a.txt");',
      "const local = (value: number): number => value;",
      "local(1);",
      "",
    ].join("\n"),
  });
  try {
    const found = calls(world, "use.ts");
    const members = found
      .map((call) => fsDirCalleeOf(world.p7 as any, call.expression))
      .filter((member) => member !== null);
    expect(members).toEqual(["openDirNoFollow", "openChild", "names", "childKind"]);
  } finally {
    world.dispose();
  }
});

test("a call to another module's function of the same name is not one of them", () => {
  const world = buildTwoWorlds({
    "use.ts": ['import { names } from "./other.js";', "names(1);", ""].join("\n"),
    "other.ts": "export function names(value: number): number { return value; }\n",
  });
  try {
    const found = calls(world, "use.ts");
    const members = found
      .map((call) => fsDirCalleeOf(world.p7 as any, call.expression))
      .filter((member) => member !== null);
    expect(members).toEqual([]);
  } finally {
    world.dispose();
  }
});

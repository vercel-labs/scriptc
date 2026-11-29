// Which members of a package record type the program's reachable code reads
// (frontend/lowering/package-member-reachability.ts). The analysis runs
// before any lowering and sees the AST and the checker only, so these tests
// load a small program per case and ask it directly.
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { loadProgram } from "../src/frontend/program-node.js";
import * as ts from "../src/frontend/ts7/adapter.js";
import {
  computePackageMemberReachability,
  type PackageMemberReachability,
} from "../src/frontend/lowering/package-member-reachability.js";

const PACKAGE_TYPES = `
export interface Widget {
  id: number;
  label: string;
  extra: string;
  render(): void;
  withLabel<T>(value: T): T;
}
export function make(): Widget { return {} as Widget; }
export function echo<S>(value: S): S { return value; }
`;

interface Loaded {
  dir: string;
  analysis: PackageMemberReachability | null;
  widget: ts.Type;
  checker: ts.TypeChecker;
  load: ReturnType<typeof loadProgram>;
}

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function load(main: string): Loaded {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-package-members-"));
  dirs.push(dir);
  mkdirSync(join(dir, "node_modules", "pkg"), { recursive: true });
  writeFileSync(
    join(dir, "node_modules", "pkg", "package.json"),
    JSON.stringify({ name: "pkg", version: "1.0.0", types: "index.ts" }),
  );
  writeFileSync(join(dir, "node_modules", "pkg", "index.ts"), PACKAGE_TYPES);
  const entry = join(dir, "main.ts");
  writeFileSync(entry, main);
  const load = loadProgram(entry);
  const program = load.program;
  const checker = program.getTypeChecker();
  const isStdlib = (sf: ts.SourceFile): boolean => program.isSourceFileDefaultLibrary(sf);
  const widgetFile = program
    .getSourceFiles()
    .find((sf) => sf.fileName.replaceAll("\\", "/").endsWith("node_modules/pkg/index.ts"));
  if (widgetFile === undefined) throw new Error("package file not loaded");
  let widget: ts.Type | null = null;
  for (const statement of widgetFile.statements.nodes) {
    if (ts.isInterfaceDeclaration(statement) && statement.name.text === "Widget") {
      widget = checker.getTypeAtLocation(statement.name);
      break;
    }
  }
  if (widget === null) throw new Error("Widget interface not found");
  const analysis = computePackageMemberReachability(
    program,
    load.moduleOrder,
    load.entry,
    isStdlib,
  );
  return { dir, analysis, widget, checker, load };
}

function members(analysis: PackageMemberReachability | null, type: ts.Type): string[] {
  const demand = analysis?.demandFor(type);
  if (demand === undefined || demand === null) throw new Error("type is not narrowed");
  if (demand.kind === "all") throw new Error(`type is whole-object demanded: ${demand.reason}`);
  if (demand.kind === "cycle") throw new Error(`type is a demand cycle: ${demand.member}`);
  return [...demand.members].sort();
}

describe("package member reachability", () => {
  test("a program with no package file pays nothing", () => {
    const dir = mkdtempSync(join(tmpdir(), "scriptc-package-members-none-"));
    dirs.push(dir);
    const entry = join(dir, "main.ts");
    writeFileSync(
      entry,
      "interface Local { a: number } const v: Local = { a: 1 }; console.log(v.a);\n",
    );
    const load = loadProgram(entry);
    const analysis = computePackageMemberReachability(
      load.program,
      load.moduleOrder,
      load.entry,
      (sf) => load.program.isSourceFileDefaultLibrary(sf),
    );
    expect(analysis).toBeNull();
  });

  test("a direct read demands that member and nothing else", () => {
    const { analysis, widget } = load(
      `import { make } from "pkg";\nconst w = make();\nconsole.log(w.id);\n`,
    );
    expect(members(analysis, widget)).toEqual(["id"]);
  });

  test("destructuring demands the destructured members", () => {
    const { analysis, widget } = load(
      `import { make } from "pkg";\nconst { label, id: key } = make();\nconsole.log(label, key);\n`,
    );
    expect(members(analysis, widget)).toEqual(["id", "label"]);
  });

  test("a call demands the called member", () => {
    const { analysis, widget } = load(`import { make } from "pkg";\nmake().render();\n`);
    expect(members(analysis, widget)).toEqual(["render"]);
  });

  test("Object.keys widens the whole record", () => {
    const { analysis, widget } = load(
      `import { make } from "pkg";\nconsole.log(Object.keys(make()));\n`,
    );
    const demand = analysis?.demandFor(widget);
    expect(demand).toMatchObject({ kind: "all", reason: "object-reflection" });
  });

  test("a dynamic key access widens the whole record", () => {
    const { analysis, widget } = load(
      `import { make } from "pkg";\nconst w = make();\nconst k: string = "id";\nconsole.log(w[k as keyof typeof w]);\n`,
    );
    const demand = analysis?.demandFor(widget);
    expect(["all", "subset"]).toContain((demand ?? { kind: "none" }).kind);
  });

  test("a read on a value passed to a function reaches the same type", () => {
    const { analysis, widget } = load(
      `import { make, type Widget } from "pkg";\nfunction show(w: Widget) { return w.label; }\nconsole.log(show(make()));\n`,
    );
    expect(members(analysis, widget)).toEqual(["label"]);
  });

  test("a generic function's type parameter carries the call site's demand", () => {
    const { analysis, widget } = load(
      `import { make } from "pkg";\nfunction echo<S>(value: S): S { return value; }\nconst w = echo(make());\nconsole.log(w.extra);\n`,
    );
    expect(members(analysis, widget)).toEqual(["extra"]);
  });

  test("a value passed into package code keeps its whole shape", () => {
    const { analysis, widget } = load(
      `import { echo, make } from "pkg";\nconst w = echo(make());\nconsole.log(w.extra);\n`,
    );
    expect(analysis?.demandFor(widget)).toMatchObject({ kind: "all", reason: "package-call" });
  });

  test("isPackageProperty separates package members from program members", () => {
    const loaded = load(
      `import { make } from "pkg";\ninterface Local { id: number }\nconst l: Local = { id: 1 };\nconsole.log(make().id, l.id);\n`,
    );
    const { analysis, widget, checker } = loaded;
    const idProp = checker.getPropertyOfType(widget, "id");
    expect(analysis?.isPackageProperty(idProp!, widget)).toBe(true);
    let local: ts.Type | null = null;
    for (const statement of loaded.load.entry.statements.nodes) {
      if (ts.isInterfaceDeclaration(statement) && statement.name.text === "Local")
        local = checker.getTypeAtLocation(statement.name);
    }
    const localProp = checker.getPropertyOfType(local!, "id");
    expect(analysis?.isPackageProperty(localProp!, local!)).toBe(false);
  });
});

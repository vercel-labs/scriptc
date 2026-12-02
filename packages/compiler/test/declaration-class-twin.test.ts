// A package can publish its runtime bundled into one module while its
// declarations describe the classes one file at a time (three.js is the
// common case: `build/three.module.js` ships the classes, and a vendored
// build copies @types/three's declarations beside it). No declaration file
// then has a runtime sibling of its own, so the sibling-pair twin
// (lib.d.ts beside lib.js) cannot name the compiled class. The class's
// declared name is the link that remains: when exactly one compiled class
// carries it in the same package scope, the declaration's instance and
// static types are that class — not a structural copy, which an instance
// the program constructed cannot convert into (SC2002) and which leaves
// self-returning methods and recursive members with no static lowering
// (SC6104).
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../src/index.js";

const impl = `
export class Vector3 {
  constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
  set(x, y, z = this.z) { this.x = x; this.y = y; this.z = z; return this; }
  clone() { return new Vector3(this.x, this.y, this.z); }
}
export class Object3D {
  constructor() { this.parent = null; this.children = []; this.name = ""; }
  add(child) { this.children.push(child); child.parent = this; return this; }
}
export class Mesh extends Object3D {
  constructor(geometry) { super(); this.geometry = geometry; }
}
export class BufferGeometry { constructor() { this.name = ""; } dispose() {} }
`;

const api = `export { Vector3, Object3D, Mesh, BufferGeometry } from "./impl.js";\n`;

const declarations = `
export declare class Vector3 {
  x: number; y: number; z: number;
  constructor(x?: number, y?: number, z?: number);
  set(x: number, y: number, z?: number): this;
  clone(): Vector3;
}
export declare class Object3D {
  constructor();
  parent: Object3D | null;
  children: Object3D[];
  name: string;
  add(child: Object3D): this;
}
export declare class Mesh extends Object3D {
  constructor(geometry: BufferGeometry);
  geometry: BufferGeometry;
}
export declare class BufferGeometry { constructor(); name: string; dispose(): void; }
`;

const apiDeclarations = `export { Vector3, Object3D, Mesh, BufferGeometry } from "./decl-types.js";\n`;

const entry = `
import { Vector3, Object3D, Mesh, BufferGeometry } from "./api.js";
const EYE = new Vector3(0, 2.5, 23.5);
EYE.set(1, 2, 3).set(3, 2, 1);
const mesh = new Mesh(new BufferGeometry());
const root = new Object3D();
root.add(mesh).add(new Object3D());
console.log(EYE.x, root.children.length);
`;

test("a declaration class bundled away from its declaration maps to the compiled class", async () => {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-declaration-class-twin-"));
  try {
    const files: [string, string][] = [
      ["impl.js", impl],
      ["api.js", api],
      ["api.d.ts", apiDeclarations],
      ["decl-types.d.ts", declarations],
      ["main.ts", entry],
    ];
    for (const [name, text] of files) await writeFile(join(dir, name), text);
    const outPath = join(dir, "main.ir.json");
    const result = await compile(join(dir, "main.ts"), {
      outDir: dir,
      outPath,
      outputKind: "ir",
    });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    // No dynamic slot (SC6104) and no structural-copy refusal (SC2002).
    expect(
      (result.warnings ?? []).filter((d) => d.code === "SC6104" || d.code === "SC2002"),
    ).toEqual([]);
    const module = deserializeModule(await readFile(outPath, "utf8"));
    const kinds = Object.fromEntries((module.globals ?? []).map((g) => [g.name, g.type.kind]));
    // The slots hold the compiled classes, not records of the declarations.
    expect(kinds["EYE"]).toBe("object");
    expect(kinds["mesh"]).toBe("object");
    expect(kinds["root"]).toBe("object");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

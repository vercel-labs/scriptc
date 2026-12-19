import { expect, test } from "vitest";
import {
  DYN,
  STRING,
  UNDEFINED_T,
  VOID,
  F64,
  type IrExpr,
  type IrFunction,
  type IrModule,
  type IrType,
} from "../../ir/ir.js";
import { emitLlvmModule } from "./emitter.js";

function sharedGraph(roots: number): IrModule {
  const loc = { file: "live-references.ts", start: 0, end: 0 };
  const leaf: IrType = { kind: "record", shapeId: "leaf" };
  const root: IrType = { kind: "record", shapeId: "root" };
  const next: IrType = { kind: "union", unionId: "next" };
  const inputs: (IrType & { kind: "union" })[] = Array.from({ length: roots }, (_, index) => ({
    kind: "union",
    unionId: `input${index}`,
  }));
  return {
    irVersion: 17,
    sourceFile: loc.file,
    entry: "main",
    records: [
      {
        id: "leaf",
        fields: [
          { name: "name", type: STRING },
          { name: "next", type: next },
          { name: "children", type: { kind: "array", elem: leaf } },
        ],
      },
      {
        id: "root",
        fields: [
          { name: "first", type: leaf },
          { name: "second", type: leaf },
        ],
      },
    ],
    unions: [
      { id: "next", arms: [leaf, UNDEFINED_T] },
      ...inputs.map((type) => ({
        id: type.unionId,
        arms: [root, leaf, STRING],
      })),
    ],
    functions: [
      { name: "main", params: [], returnType: VOID, locals: [], body: [], loc },
      ...inputs.map((type, index): IrFunction => ({
        name: `box${index}`,
        params: [{ name: "value", localId: "value", type }],
        returnType: DYN,
        locals: [{ id: "value", name: "value", type, mutable: false }],
        loc,
        body: [
          {
            kind: "return" as const,
            value: {
              kind: "dynFrom" as const,
              value: { kind: "varRef" as const, localId: "value", type, loc },
              liveRef: true,
              type: DYN,
              loc,
            },
            loc,
          },
        ],
      })),
    ],
  };
}

test("overlapping union roots share the recursive materialization graph", () => {
  for (const pointerBits of [32, 64] as const) {
    for (const roots of [2, 32]) {
      const llvm = emitLlvmModule(sharedGraph(roots), { pointerBits });
      const materializers = [
        ...llvm.matchAll(
          /^define internal ptr @\S+(?:\.i32)?\(ptr %p\).*; materialize live stream value (.+)$/gm,
        ),
      ];
      // One record root, one recursive leaf, and its array, independent of
      // how many enclosing union arms reach the shared graph.
      expect(materializers).toHaveLength(3);
      expect(new Set(materializers.map((match) => match[1])).size).toBe(3);
      expect(llvm.match(/; materialize live union value /g)).toHaveLength(roots + 1);
      const symbols = [...llvm.matchAll(/^define .*? @(\S+)\(/gm)].map((match) => match[1]);
      expect(new Set(symbols).size).toBe(symbols.length);
    }
  }
});

test("converter registries belong to one emitted module", () => {
  const original = sharedGraph(2);
  const first = emitLlvmModule(original);
  const changed = sharedGraph(2);
  changed.records![0]!.fields.push({ name: "extra", type: STRING });
  const second = emitLlvmModule(changed);
  expect(second).not.toBe(first);
  expect(emitLlvmModule(original)).toBe(first);
});

test("live record capsules bind field hooks in snapshot order", () => {
  const module = sharedGraph(1);
  module.records!.push({
    id: "numbered",
    fields: [
      { name: "0", type: STRING },
      { name: "name", type: STRING },
    ],
  });
  module.unions!.push({
    id: "numberedInput",
    arms: [{ kind: "record", shapeId: "numbered" }, STRING],
  });
  const loc = { file: "live-references.ts", start: 0, end: 0 };
  const type: IrType = { kind: "union", unionId: "numberedInput" };
  module.functions.push({
    name: "boxNumbered",
    params: [{ name: "value", localId: "value", type }],
    returnType: DYN,
    locals: [{ id: "value", name: "value", type, mutable: false }],
    loc,
    body: [
      {
        kind: "return",
        value: {
          kind: "dynFrom",
          value: { kind: "varRef", localId: "value", type, loc },
          liveRef: true,
          type: DYN,
          loc,
        },
        loc,
      },
    ],
  });
  const llvm = emitLlvmModule(module, { pointerBits: 64 });
  const tables = [
    ...llvm.matchAll(
      /^@(\S+)_rops = internal global \{ i64, ptr, ptr, ptr, i8, ptr, ptr, ptr, ptr, ptr \} \{ i64 (\d+), /gm,
    ),
  ];
  // root and leaf get field hooks; the record with an index-like field name
  // keeps every operation on its snapshot, whose keys sort that name first.
  expect(tables.map((match) => Number(match[2])).sort()).toEqual([2, 3]);
  expect(llvm).toMatch(/; materialize live stream value record:numbered$/m);
  const leafNames = llvm.match(/^@\S+_names = internal constant \[3 x ptr\] \[(.+)\]$/m);
  expect(leafNames).not.toBeNull();
  const binds = llvm.match(/call void @scr_dyn_typed_ref_bind_record\(/g) ?? [];
  expect(binds.length).toBeGreaterThan(0);
  expect(llvm).toMatch(
    /define internal zeroext i1 @\S+_has(?:\.i32)?\(ptr %p, i64 %i\).*; live field presence of record:leaf/,
  );
});

test("class instance capsules bind prototype member names by exact class", () => {
  const loc = { file: "live-references.ts", start: 0, end: 0 };
  const base: IrType = { kind: "object", className: "Base" };
  const module: IrModule = {
    irVersion: 17,
    sourceFile: loc.file,
    entry: "main",
    classes: [
      { name: "Base", fields: [{ name: "size", type: STRING }], prototypeNames: ["grow"], loc },
      {
        name: "Derived",
        base: "Base",
        fields: [{ name: "size", type: STRING }],
        prototypeNames: ["shrink", "grow"],
        loc,
      },
    ],
    functions: [
      { name: "main", params: [], returnType: VOID, locals: [], body: [], loc },
      {
        name: "box",
        params: [{ name: "value", localId: "value", type: base }],
        returnType: DYN,
        locals: [{ id: "value", name: "value", type: base, mutable: false }],
        loc,
        body: [
          {
            kind: "return",
            value: {
              kind: "dynFrom",
              value: { kind: "varRef", localId: "value", type: base, loc },
              liveRef: true,
              type: DYN,
              loc,
            },
            loc,
          },
        ],
      },
    ],
  };
  const llvm = emitLlvmModule(module, { pointerBits: 64 });
  const tables = [...llvm.matchAll(/^@(\S+)_cnames = internal constant \[(\d+) x ptr\]/gm)].map(
    (match) => Number(match[2]),
  );
  // Base: constructor, grow. Derived: constructor, shrink, grow (deduplicated).
  expect(tables.sort()).toEqual([2, 3]);
  expect(llvm).toMatch(
    /^define internal ptr @\S+_cexact\(ptr %p\).*; exact class members of Base$/m,
  );
  expect(llvm).toMatch(/call void @scr_dyn_typed_ref_bind_class\(/);
});

/** A program that boxes one class instance and stores an extra on it, with
 * the extra fields `extraFields` appended to the class's declared ones. */
function bagClassModule(extraFields: { name: string; type: IrType }[]): IrModule {
  const loc = { file: "live-references.ts", start: 0, end: 0 };
  const type: IrType = { kind: "object", className: "Widget" };
  const view: IrExpr = {
    kind: "dynFrom",
    value: { kind: "varRef" as const, localId: "value", type, loc },
    liveRef: true,
    type: DYN,
    loc,
  };
  return {
    irVersion: 17,
    sourceFile: loc.file,
    entry: "main",
    classes: [
      {
        name: "Widget",
        fields: [
          { name: "b", type: STRING },
          { name: "aa", type: STRING },
          { name: "a", type: STRING },
          { name: "%dynProperties", type: DYN },
          ...extraFields,
        ],
        loc,
      },
    ],
    functions: [
      { name: "main", params: [], returnType: VOID, locals: [], body: [], loc },
      {
        name: "box",
        params: [{ name: "value", localId: "value", type }],
        returnType: DYN,
        locals: [{ id: "value", name: "value", type, mutable: false }],
        loc,
        body: [{ kind: "return", value: view, loc }],
      },
      {
        name: "write",
        params: [{ name: "value", localId: "value", type }],
        returnType: VOID,
        locals: [{ id: "value", name: "value", type, mutable: false }],
        loc,
        body: [
          {
            kind: "exprStmt",
            expr: {
              kind: "libCall",
              fn: "dyn.keySet",
              args: [
                view,
                { kind: "strLit", value: "extra", type: STRING, loc },
                {
                  kind: "dynFrom",
                  value: { kind: "strLit", value: "x", type: STRING, loc },
                  type: DYN,
                  loc,
                },
              ],
              type: VOID,
              loc,
            },
            loc,
          },
        ],
      },
    ],
  };
}

test("class capsules with a property bag bind the extras fast path", () => {
  const llvm = emitLlvmModule(bagClassModule([]), { pointerBits: 64 });
  // The ops table gains its three extras members.
  expect(llvm).toMatch(
    /^@\S+_cops = internal constant \{ ptr, i64, ptr, ptr, ptr, i64, ptr, ptr, i64, ptr, ptr \}/m,
  );
  expect(llvm).toMatch(/^define internal ptr @\S+_cbag\(ptr %p\).*; property bag slot of Widget$/m);
  // The helpers return the address of the %dynProperties slot itself.
  expect(llvm).toMatch(/getelementptr inbounds %\S+, ptr %p, i64 0, i32 [0-9]+\n\s+ret ptr %slot/);
  // The field names are sorted by (byte length, bytes): a, b, aa.
  const literals = new Map(
    [...llvm.matchAll(/^@(sc_lit_\d+) = [^\n]*c"((?:[^"\\]|\\.)*?)\\00"/gm)].map(
      (match) => [match[1]!, match[2]!] as const,
    ),
  );
  const fields = llvm.match(/^@(\S+)_ffields = internal constant \[(\d+) x ptr\] \[(.+)\]$/m);
  expect(fields).not.toBeNull();
  expect(Number(fields![2])).toBe(3);
  expect([...fields![3]!.matchAll(/@(sc_lit_\d+)/g)].map((m) => literals.get(m[1]!))).toEqual([
    "a",
    "b",
    "aa",
  ]);
  expect(llvm).toMatch(
    /\} \{ ptr null, i64 1, ptr @\S+_cnames, ptr @sc_lit_\d+, ptr null, i64 0, ptr null, ptr null, i64 3, ptr @\S+_ffields, ptr @\S+_cbag \}/,
  );
});

test("the field table sorts by the stored bytes of a lone surrogate", () => {
  const llvm = emitLlvmModule(
    bagClassModule([
      { name: "\ufffd", type: STRING },
      { name: "\ud800", type: STRING },
    ]),
    { pointerBits: 64 },
  );
  const escape = (bytes: string): string | undefined => {
    for (const match of llvm.matchAll(/^@(sc_lit_\d+) = [^\n]*c"([^"]*)"/gm))
      if (match[2]!.startsWith(bytes)) return match[1]!;
    return undefined;
  };
  // The runtime compares the bytes it stores, and WTF-8 keeps a lone
  // surrogate's own three bytes: U+D800 sorts before U+FFFD whatever order
  // the class declared them in.
  const surrogate = escape("\\ED\\A0\\80");
  const replacement = escape("\\EF\\BF\\BD");
  expect(surrogate).toBeDefined();
  expect(replacement).toBeDefined();
  const fields = llvm.match(/^@(\S+)_ffields = internal constant \[(\d+) x ptr\] \[(.+)\]$/m);
  expect(fields).not.toBeNull();
  const order = [...fields![3]!.matchAll(/@(sc_lit_\d+)/g)].map((match) => match[1]!);
  expect(order.indexOf(surrogate!)).toBeGreaterThan(-1);
  expect(order.indexOf(surrogate!)).toBeLessThan(order.indexOf(replacement!));
});

test("class capsules whose view another materializer shapes keep extras off", () => {
  // An attributes word moves the view into the class's own integrity state.
  const llvm = emitLlvmModule(bagClassModule([{ name: "%attributes", type: F64 }]), {
    pointerBits: 64,
  });
  expect(llvm).toMatch(
    /^@\S+_cops = internal constant \{ ptr, i64, ptr, ptr, ptr, i64, ptr, ptr, i64, ptr, ptr \} \{ ptr null, i64 1, ptr @\S+_cnames, ptr @sc_lit_\d+, ptr null, i64 0, ptr null, ptr null, i64 0, ptr null, ptr null \}$/m,
  );
  expect(llvm).not.toMatch(/_ffields = /);
  expect(llvm).not.toMatch(/; property bag slot of/);
});

test("class commits leave native fields out of the bag copy", () => {
  for (const [extra, copy] of [
    [[], "scr_dyn_copy_property_descriptors_except"],
    [[{ name: "%attributes", type: F64 }], "scr_dyn_copy_property_descriptors_except_fields"],
  ] as const) {
    const llvm = emitLlvmModule(bagClassModule([...extra]), { pointerBits: 64 });
    const literals = new Map(
      [...llvm.matchAll(/^@(sc_lit_\d+) = [^\n]*c"((?:[^"\\]|\\.)*?)\\00"/gm)].map(
        (match) => [match[1]!, match[2]!] as const,
      ),
    );
    // The commit names the native fields in an interned table, in
    // declaration order, and hands it to the copy.
    const table = llvm.match(
      /^@(\S+_commit_except) = internal constant \[(\d+) x ptr\] \[(.+)\]$/m,
    );
    expect(table).not.toBeNull();
    expect([...table![3]!.matchAll(/@(sc_lit_\d+)/g)].map((m) => literals.get(m[1]!))).toEqual([
      "b",
      "aa",
      "a",
    ]);
    expect(llvm).toContain(`declare ptr @${copy}(ptr, ptr, ptr, i64)`);
    expect(llvm).toMatch(
      new RegExp(`%bag_copy = call ptr @${copy}\\(ptr %bag, ptr %d, ptr @${table![1]}, i64 3\\)`),
    );
    // No field is deleted from the bag one by one.
    expect(llvm).not.toMatch(/call void @scr_dyn_(?:obj_delete_field|key_delete)\(ptr %bag/);
  }
});

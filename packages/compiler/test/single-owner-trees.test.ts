import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { buildFromIr } from "../../experimental/ir.js";
import {
  IR_ENVELOPE_FORMAT,
  IR_ENVELOPE_VERSION,
  type IrCapability,
  type IrInputEnvelope,
} from "../src/ir/external-format.js";
import {
  BOOL,
  I64,
  NULL_T,
  STRING,
  VOID,
  type IrExpr,
  type IrModule,
  type IrStmt,
  type IrType,
} from "../src/ir/ir.js";
import { IR_VERSION, serializeModule } from "../src/ir/serialize.js";

const loc = { file: "single-owner-tree.ir.json", start: 0, end: 1 };
const i64 = (n: number): IrExpr => ({
  kind: "numLit",
  value: n,
  spelling: String(n),
  type: I64,
  loc,
});
const ref = (localId: string, type: IrType): IrExpr => ({ kind: "varRef", localId, type, loc });

const nodeT: IrType = { kind: "object", className: "Node" };
const treeT: IrType = { kind: "union", unionId: "Tree" };
const rootRecT: IrType = { kind: "record", shapeId: "Root" };

const nullTree = (): IrExpr => ({
  kind: "unionWrap",
  unionId: "Tree",
  tag: 1,
  value: { kind: "unitLit", unit: "null", type: NULL_T, loc },
  type: treeT,
  loc,
});
const wrapNode = (v: IrExpr): IrExpr => ({
  kind: "unionWrap",
  unionId: "Tree",
  tag: 0,
  value: v,
  type: treeT,
  loc,
});
const narrowNode = (v: IrExpr): IrExpr => ({
  kind: "unionNarrow",
  unionId: "Tree",
  tag: 0,
  value: v,
  type: nodeT,
  loc,
});
const isNull = (v: IrExpr): IrExpr => ({
  kind: "unionIsTag",
  unionId: "Tree",
  tag: 1,
  negated: false,
  value: v,
  type: BOOL,
  loc,
});

function envelopeOf(mod: IrModule, capabilities: readonly IrCapability[]): string {
  const env: IrInputEnvelope = {
    format: IR_ENVELOPE_FORMAT,
    formatVersion: IR_ENVELOPE_VERSION,
    irVersion: mod.irVersion,
    runtimeAbi: { min: 55, max: 55 },
    capabilities: [...capabilities],
    sources: [{ file: loc.file }],
    module: mod,
  };
  const head = JSON.stringify({ ...env, module: null });
  return `${head.slice(0, head.lastIndexOf('"module":null'))}"module":${serializeModule(mod, true)}}`;
}

function makeTreeModule(singleOwner = true): IrModule {
  const ctorBody: IrStmt[] = [
    {
      kind: "fieldSet",
      obj: ref("this", nodeT),
      className: "Node",
      field: "key",
      value: ref("k", I64),
      loc,
    },
    {
      kind: "fieldSet",
      obj: ref("this", nodeT),
      className: "Node",
      field: "left",
      value: ref("l", treeT),
      loc,
    },
    {
      kind: "fieldSet",
      obj: ref("this", nodeT),
      className: "Node",
      field: "right",
      value: ref("r", treeT),
      loc,
    },
  ];

  // rotateLeft(t: Node): Node — exercises atomic fieldTake (`take: true`) on
  // mutable single-owner children and moves ownership without RC or cycles.
  const rotateLeftBody: IrStmt[] = [
    {
      kind: "varDecl",
      localId: "r",
      init: {
        kind: "fieldGet",
        obj: ref("t", nodeT),
        className: "Node",
        field: "right",
        type: treeT,
        take: true,
        loc,
      },
      loc,
    },
    {
      kind: "if",
      cond: isNull(ref("r", treeT)),
      then: [{ kind: "return", value: ref("t", nodeT), loc }],
      else_: null,
      loc,
    },
    { kind: "varDecl", localId: "rn", init: narrowNode(ref("r", treeT)), loc },
    {
      kind: "varDecl",
      localId: "rl",
      init: {
        kind: "fieldGet",
        obj: ref("rn", nodeT),
        className: "Node",
        field: "left",
        type: treeT,
        take: true,
        loc,
      },
      loc,
    },
    {
      kind: "fieldSet",
      obj: ref("t", nodeT),
      className: "Node",
      field: "right",
      value: ref("rl", treeT),
      loc,
    },
    {
      kind: "fieldSet",
      obj: ref("rn", nodeT),
      className: "Node",
      field: "left",
      value: wrapNode(ref("t", nodeT)),
      loc,
    },
    { kind: "return", value: ref("rn", nodeT), loc },
  ];

  // insert(t: Tree, k: i64): Node
  const insertBody: IrStmt[] = [
    {
      kind: "if",
      cond: isNull(ref("t", treeT)),
      then: [
        {
          kind: "return",
          value: {
            kind: "new",
            className: "Node",
            args: [ref("k", I64), nullTree(), nullTree()],
            type: nodeT,
            loc,
          },
          loc,
        },
      ],
      else_: null,
      loc,
    },
    { kind: "varDecl", localId: "n", init: narrowNode(ref("t", treeT)), loc },
    {
      kind: "if",
      cond: {
        kind: "bin",
        op: "<",
        left: ref("k", I64),
        right: {
          kind: "fieldGet",
          obj: ref("n", nodeT),
          className: "Node",
          field: "key",
          type: I64,
          loc,
        },
        type: BOOL,
        loc,
      },
      then: [
        {
          kind: "varDecl",
          localId: "nl",
          init: {
            kind: "call",
            callee: "insert",
            args: [
              {
                kind: "fieldGet",
                obj: ref("n", nodeT),
                className: "Node",
                field: "left",
                type: treeT,
                take: true,
                loc,
              },
              ref("k", I64),
            ],
            type: nodeT,
            loc,
          },
          loc,
        },
        {
          kind: "fieldSet",
          obj: ref("n", nodeT),
          className: "Node",
          field: "left",
          value: wrapNode(ref("nl", nodeT)),
          loc,
        },
        { kind: "return", value: ref("n", nodeT), loc },
      ],
      else_: [
        {
          kind: "varDecl",
          localId: "nr",
          init: {
            kind: "call",
            callee: "insert",
            args: [
              {
                kind: "fieldGet",
                obj: ref("n", nodeT),
                className: "Node",
                field: "right",
                type: treeT,
                take: true,
                loc,
              },
              ref("k", I64),
            ],
            type: nodeT,
            loc,
          },
          loc,
        },
        {
          kind: "fieldSet",
          obj: ref("n", nodeT),
          className: "Node",
          field: "right",
          value: wrapNode(ref("nr", nodeT)),
          loc,
        },
        {
          kind: "return",
          value: { kind: "call", callee: "rotateLeft", args: [ref("n", nodeT)], type: nodeT, loc },
          loc,
        },
      ],
      loc,
    },
  ];

  // contains(t: Tree, k: i64): i64 — borrowed iterative walk with reassigned
  // borrowed pointer `cur = k < cur.key ? cur.left : cur.right`.
  const containsBody: IrStmt[] = [
    { kind: "varDecl", localId: "cur", init: ref("t", treeT), loc },
    {
      kind: "while",
      cond: { kind: "unary", op: "!", operand: isNull(ref("cur", treeT)), type: BOOL, loc },
      body: [
        {
          kind: "varDecl",
          localId: "ck",
          init: {
            kind: "fieldGet",
            obj: narrowNode(ref("cur", treeT)),
            className: "Node",
            field: "key",
            type: I64,
            loc,
          },
          loc,
        },
        {
          kind: "if",
          cond: {
            kind: "bin",
            op: "===",
            left: ref("k", I64),
            right: ref("ck", I64),
            type: BOOL,
            loc,
          },
          then: [{ kind: "return", value: i64(1), loc }],
          else_: null,
          loc,
        },
        {
          kind: "assign",
          localId: "cur",
          value: {
            kind: "ternary",
            cond: {
              kind: "bin",
              op: "<",
              left: ref("k", I64),
              right: ref("ck", I64),
              type: BOOL,
              loc,
            },
            then: {
              kind: "fieldGet",
              obj: narrowNode(ref("cur", treeT)),
              className: "Node",
              field: "left",
              type: treeT,
              loc,
            },
            else_: {
              kind: "fieldGet",
              obj: narrowNode(ref("cur", treeT)),
              className: "Node",
              field: "right",
              type: treeT,
              loc,
            },
            type: treeT,
            loc,
          },
          loc,
        },
      ],
      loc,
    },
    { kind: "return", value: i64(0), loc },
  ];

  // main: insert 0..19 into a Root record, query hits and misses, then tear down.
  const mainBody: IrStmt[] = [
    {
      kind: "varDecl",
      localId: "root",
      init: {
        kind: "recordLit",
        fields: [{ name: "node", value: nullTree() }],
        type: rootRecT,
        loc,
      },
      loc,
    },
    {
      kind: "for",
      init: { kind: "varDecl", localId: "i", init: i64(0), loc },
      cond: { kind: "bin", op: "<", left: ref("i", I64), right: i64(20), type: BOOL, loc },
      update: {
        kind: "assign",
        localId: "i",
        value: { kind: "bin", op: "+", left: ref("i", I64), right: i64(1), type: I64, loc },
        loc,
      },
      body: [
        {
          kind: "varDecl",
          localId: "next",
          init: {
            kind: "call",
            callee: "insert",
            args: [
              {
                kind: "recordGet",
                obj: ref("root", rootRecT),
                shapeId: "Root",
                field: "node",
                type: treeT,
                take: true,
                loc,
              },
              ref("i", I64),
            ],
            type: nodeT,
            loc,
          },
          loc,
        },
        {
          kind: "recordSet",
          obj: ref("root", rootRecT),
          shapeId: "Root",
          field: "node",
          value: wrapNode(ref("next", nodeT)),
          loc,
        },
      ],
      loc,
    },
    { kind: "varDecl", localId: "hits", init: i64(0), loc },
    {
      kind: "for",
      init: { kind: "varDecl", localId: "q", init: i64(0), loc },
      cond: { kind: "bin", op: "<", left: ref("q", I64), right: i64(30), type: BOOL, loc },
      update: {
        kind: "assign",
        localId: "q",
        value: { kind: "bin", op: "+", left: ref("q", I64), right: i64(1), type: I64, loc },
        loc,
      },
      body: [
        {
          kind: "assign",
          localId: "hits",
          value: {
            kind: "bin",
            op: "+",
            left: ref("hits", I64),
            right: {
              kind: "call",
              callee: "contains",
              args: [
                {
                  kind: "recordGet",
                  obj: ref("root", rootRecT),
                  shapeId: "Root",
                  field: "node",
                  type: treeT,
                  loc,
                },
                ref("q", I64),
              ],
              type: I64,
              loc,
            },
            type: I64,
            loc,
          },
          loc,
        },
      ],
      loc,
    },
    {
      kind: "exprStmt",
      expr: {
        kind: "libCall",
        fn: "process.stdoutWrite",
        args: [
          {
            kind: "strConcat",
            left: {
              kind: "libCall",
              fn: "int.i64ToString",
              args: [ref("hits", I64), i64(10)],
              type: STRING,
              loc,
            },
            right: { kind: "strLit", value: "\n", type: STRING, loc },
            type: STRING,
            loc,
          },
        ],
        type: BOOL,
        loc,
      },
      loc,
    },
  ];

  return {
    irVersion: IR_VERSION,
    sourceFile: loc.file,
    entry: "main",
    classes: [
      {
        name: "Node",
        ...(singleOwner ? { singleOwner: true as const } : {}),
        fields: [
          { name: "key", type: I64 },
          { name: "left", type: treeT },
          { name: "right", type: treeT },
        ],
        loc,
      },
    ],
    records: [{ id: "Root", fields: [{ name: "node", type: treeT }] }],
    unions: [{ id: "Tree", arms: [nodeT, NULL_T] }],
    functions: [
      {
        name: "%Node.constructor",
        params: [
          { localId: "this", name: "this", type: nodeT },
          { localId: "k", name: "k", type: I64 },
          { localId: "l", name: "l", type: treeT },
          { localId: "r", name: "r", type: treeT },
        ],
        returnType: VOID,
        locals: [
          { id: "this", name: "this", type: nodeT, mutable: false },
          { id: "k", name: "k", type: I64, mutable: false },
          { id: "l", name: "l", type: treeT, mutable: false },
          { id: "r", name: "r", type: treeT, mutable: false },
        ],
        body: ctorBody,
        loc,
      },
      {
        name: "rotateLeft",
        params: [{ localId: "t", name: "t", type: nodeT }],
        returnType: nodeT,
        locals: [
          { id: "t", name: "t", type: nodeT, mutable: false },
          { id: "r", name: "r", type: treeT, mutable: false },
          { id: "rn", name: "rn", type: nodeT, mutable: false },
          { id: "rl", name: "rl", type: treeT, mutable: false },
        ],
        body: rotateLeftBody,
        loc,
      },
      {
        name: "insert",
        params: [
          { localId: "t", name: "t", type: treeT },
          { localId: "k", name: "k", type: I64 },
        ],
        returnType: nodeT,
        locals: [
          { id: "t", name: "t", type: treeT, mutable: false },
          { id: "k", name: "k", type: I64, mutable: false },
          { id: "n", name: "n", type: nodeT, mutable: false },
          { id: "nl", name: "nl", type: nodeT, mutable: false },
          { id: "nr", name: "nr", type: nodeT, mutable: false },
        ],
        body: insertBody,
        loc,
      },
      {
        name: "contains",
        params: [
          { localId: "t", name: "t", type: treeT },
          { localId: "k", name: "k", type: I64 },
        ],
        returnType: I64,
        locals: [
          { id: "t", name: "t", type: treeT, mutable: false },
          { id: "k", name: "k", type: I64, mutable: false },
          { id: "cur", name: "cur", type: treeT, mutable: true },
          { id: "ck", name: "ck", type: I64, mutable: false },
        ],
        body: containsBody,
        loc,
      },
      {
        name: "main",
        params: [],
        returnType: VOID,
        locals: [
          { id: "root", name: "root", type: rootRecT, mutable: false },
          { id: "i", name: "i", type: I64, mutable: true },
          { id: "next", name: "next", type: nodeT, mutable: false },
          { id: "hits", name: "hits", type: I64, mutable: true },
          { id: "q", name: "q", type: I64, mutable: true },
        ],
        body: mainBody,
        loc,
      },
    ],
  };
}

test("singleOwner class with mutable rotations and fieldTake skips RC and cycle tracing", async () => {
  const mod = makeTreeModule(true);
  const text = envelopeOf(mod, [
    "core-static",
    "classes",
    "records",
    "unions",
    "ints",
    "single-owner",
  ]);
  const dir = mkdtempSync(join(tmpdir(), "scriptc-single-owner-"));
  try {
    const outPath = join(dir, "tree-speed");
    const built = await buildFromIr(text, {
      outPath,
      outDir: dir,
      optimization: "speed",
      keepLlvm: true,
    });
    expect(built.ok, built.ok ? "" : JSON.stringify(built.diagnostics)).toBe(true);
    if (!built.ok) return;

    const llvm = readFileSync(built.llvmPath!, "utf8");
    // Struct has no RC header word: fields start at 0 ({ i64, ptr, ptr }).
    expect(llvm).toContain("%sc_o_Node = type { i64, ptr, ptr } ; class Node (no count: a tree)");
    // No cycle collector tracing or retain calls for Node.
    expect(llvm).not.toContain("@sc_trace_Node");
    expect(llvm).not.toContain("@scr_cyc_");
    expect(llvm).not.toContain("call ptr @sc_retain_Node");

    expect(execFileSync(built.path, [], { encoding: "utf8" })).toBe("20\n");

    // Sanitized build (ASan + runtime RC audit): zero leaks, UAF, or double-free.
    const sanOut = join(dir, "tree-san");
    const sanBuilt = await buildFromIr(text, { outPath: sanOut, outDir: dir, sanitize: true });
    expect(sanBuilt.ok, sanBuilt.ok ? "" : JSON.stringify(sanBuilt.diagnostics)).toBe(true);
    if (!sanBuilt.ok) return;
    expect(execFileSync(sanBuilt.path, [], { encoding: "utf8" })).toBe("20\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("singleOwner rejects missing capability, non-nullable take, and aliasing writes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-single-owner-neg-"));
  try {
    // 1. Missing "single-owner" capability -> capability refusal
    const mod = makeTreeModule(true);
    const missingCap = await buildFromIr(
      envelopeOf(mod, ["core-static", "classes", "records", "unions", "ints"]),
      { outPath: join(dir, "no-cap"), outDir: dir },
    );
    expect(missingCap.ok).toBe(false);
    if (!missingCap.ok) {
      expect(missingCap.diagnostics.some((d) => d.message.includes("single-owner"))).toBe(true);
    }

    // 2. Aliasing a single-owner child without `take: true` -> SingleOwner contract error
    const badAlias = makeTreeModule(true);
    const rot = badAlias.functions.find((f) => f.name === "rotateLeft")!;
    const firstDecl = rot.body[0]! as Extract<IrStmt, { kind: "varDecl" }>;
    const fg = firstDecl.init! as Extract<IrExpr, { kind: "fieldGet" }>;
    delete fg.take;
    const aliasRes = await buildFromIr(
      envelopeOf(badAlias, ["core-static", "classes", "records", "unions", "ints", "single-owner"]),
      { outPath: join(dir, "bad-alias"), outDir: dir },
    );
    expect(aliasRes.ok).toBe(false);
    if (!aliasRes.ok) {
      expect(aliasRes.diagnostics.some((d) => d.message.includes("SingleOwner"))).toBe(true);
    }

    // 3. `take: true` on non-nullable scalar field -> validator refusal
    const badTake = makeTreeModule(true);
    const ins = badTake.functions.find((f) => f.name === "insert")!;
    const ifStmt = ins.body[2]! as Extract<IrStmt, { kind: "if" }>;
    const keyGet = (ifStmt.cond as Extract<IrExpr, { kind: "bin" }>).right as Extract<
      IrExpr,
      { kind: "fieldGet" }
    >;
    keyGet.take = true;
    const takeRes = await buildFromIr(
      envelopeOf(badTake, ["core-static", "classes", "records", "unions", "ints", "single-owner"]),
      { outPath: join(dir, "bad-take"), outDir: dir },
    );
    expect(takeRes.ok).toBe(false);
    if (!takeRes.ok) {
      expect(takeRes.diagnostics.some((d) => d.message.includes("single-arm nullable union"))).toBe(
        true,
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("destructive take on a constructor-only field disables final-field borrowing and passes under ASan", async () => {
  const boxT: IrType = { kind: "object", className: "Box" };
  const optStrT: IrType = { kind: "union", unionId: "OptStr" };
  const wrapStr = (v: IrExpr): IrExpr => ({
    kind: "unionWrap",
    unionId: "OptStr",
    tag: 0,
    value: v,
    type: optStrT,
    loc,
  });
  const narrowStr = (v: IrExpr): IrExpr => ({
    kind: "unionNarrow",
    unionId: "OptStr",
    tag: 0,
    value: v,
    type: STRING,
    loc,
  });
  const mod: IrModule = {
    irVersion: IR_VERSION,
    sourceFile: loc.file,
    entry: "main",
    classes: [{ name: "Box", fields: [{ name: "s", type: optStrT }], loc }],
    unions: [{ id: "OptStr", arms: [STRING, NULL_T] }],
    functions: [
      {
        name: "%Box.constructor",
        params: [
          { localId: "this", name: "this", type: boxT },
          { localId: "s", name: "s", type: optStrT },
        ],
        returnType: VOID,
        locals: [
          { id: "this", name: "this", type: boxT, mutable: false },
          { id: "s", name: "s", type: optStrT, mutable: false },
        ],
        body: [
          {
            kind: "fieldSet",
            obj: ref("this", boxT),
            className: "Box",
            field: "s",
            value: ref("s", optStrT),
            loc,
          },
        ],
        loc,
      },
      {
        name: "makeBox",
        params: [{ localId: "n", name: "n", type: I64 }],
        returnType: boxT,
        locals: [{ id: "n", name: "n", type: I64, mutable: false }],
        body: [
          {
            kind: "return",
            value: {
              kind: "new",
              className: "Box",
              type: boxT,
              loc,
              args: [
                wrapStr({
                  kind: "strConcat",
                  left: { kind: "strLit", value: "hello-heap-string-", type: STRING, loc },
                  right: {
                    kind: "libCall",
                    fn: "int.i64ToString",
                    args: [ref("n", I64), i64(10)],
                    type: STRING,
                    loc,
                  },
                  type: STRING,
                  loc,
                }),
              ],
            },
            loc,
          },
        ],
        loc,
      },
      {
        name: "takeAndDrop",
        params: [{ localId: "b", name: "b", type: boxT }],
        returnType: I64,
        locals: [{ id: "b", name: "b", type: boxT, mutable: false }],
        body: [
          {
            kind: "exprStmt",
            expr: {
              kind: "fieldGet",
              obj: ref("b", boxT),
              className: "Box",
              field: "s",
              type: optStrT,
              take: true,
              loc,
            },
            loc,
          },
          { kind: "return", value: i64(1), loc },
        ],
        loc,
      },
      {
        name: "useBoth",
        params: [
          { localId: "first", name: "first", type: optStrT },
          { localId: "n", name: "n", type: I64 },
        ],
        returnType: VOID,
        locals: [
          { id: "first", name: "first", type: optStrT, mutable: false },
          { id: "n", name: "n", type: I64, mutable: false },
        ],
        body: [
          {
            kind: "exprStmt",
            expr: {
              kind: "libCall",
              fn: "process.stdoutWrite",
              args: [narrowStr(ref("first", optStrT))],
              type: BOOL,
              loc,
            },
            loc,
          },
        ],
        loc,
      },
      {
        name: "runBox",
        params: [{ localId: "b", name: "b", type: boxT }],
        returnType: VOID,
        locals: [{ id: "b", name: "b", type: boxT, mutable: false }],
        body: [
          {
            kind: "exprStmt",
            expr: {
              kind: "call",
              callee: "useBoth",
              type: VOID,
              loc,
              args: [
                {
                  kind: "fieldGet",
                  obj: ref("b", boxT),
                  className: "Box",
                  field: "s",
                  type: optStrT,
                  loc,
                },
                {
                  kind: "call",
                  callee: "takeAndDrop",
                  type: I64,
                  loc,
                  args: [ref("b", boxT)],
                },
              ],
            },
            loc,
          },
        ],
        loc,
      },
      {
        name: "main",
        params: [],
        returnType: VOID,
        locals: [{ id: "b", name: "b", type: boxT, mutable: false }],
        body: [
          {
            kind: "varDecl",
            localId: "b",
            init: { kind: "call", callee: "makeBox", args: [i64(42)], type: boxT, loc },
            loc,
          },
          {
            kind: "exprStmt",
            expr: { kind: "call", callee: "runBox", args: [ref("b", boxT)], type: VOID, loc },
            loc,
          },
        ],
        loc,
      },
    ],
  };

  const dir = mkdtempSync(join(tmpdir(), "scriptc-take-final-asan-"));
  try {
    const sanPath = join(dir, "take-final-san");
    const built = await buildFromIr(
      envelopeOf(mod, ["core-static", "classes", "unions", "ints", "single-owner"]),
      { outPath: sanPath, outDir: dir, sanitize: true },
    );
    if (!built.ok) throw new Error(JSON.stringify(built.diagnostics, null, 2));
    expect(execFileSync(sanPath, { encoding: "utf8" })).toBe("hello-heap-string-42");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("non-take record field read of a single-owner class cannot bind an unretained local across field replacement", async () => {
  const holderT: IrType = { kind: "record", shapeId: "Holder" };
  const makeHolderMod = (useTake: boolean): IrModule => ({
    irVersion: IR_VERSION,
    sourceFile: loc.file,
    entry: "main",
    classes: [{ name: "Node", singleOwner: true, fields: [{ name: "key", type: I64 }], loc }],
    records: [{ id: "Holder", fields: [{ name: "node", type: treeT }] }],
    unions: [{ id: "Tree", arms: [nodeT, NULL_T] }],
    functions: [
      {
        name: "%Node.constructor",
        params: [
          { localId: "this", name: "this", type: nodeT },
          { localId: "k", name: "k", type: I64 },
        ],
        returnType: VOID,
        locals: [
          { id: "this", name: "this", type: nodeT, mutable: false },
          { id: "k", name: "k", type: I64, mutable: false },
        ],
        body: [
          {
            kind: "fieldSet",
            obj: ref("this", nodeT),
            className: "Node",
            field: "key",
            value: ref("k", I64),
            loc,
          },
        ],
        loc,
      },
      {
        name: "replaceAndRead",
        params: [{ localId: "h", name: "h", type: holderT }],
        returnType: I64,
        locals: [
          { id: "h", name: "h", type: holderT, mutable: false },
          { id: "b", name: "b", type: treeT, mutable: false },
        ],
        body: [
          {
            kind: "varDecl",
            localId: "b",
            init: {
              kind: "recordGet",
              obj: ref("h", holderT),
              shapeId: "Holder",
              field: "node",
              type: treeT,
              ...(useTake ? { take: true as const } : {}),
              loc,
            },
            loc,
          },
          {
            kind: "recordSet",
            obj: ref("h", holderT),
            shapeId: "Holder",
            field: "node",
            value: wrapNode({ kind: "new", className: "Node", args: [i64(99)], type: nodeT, loc }),
            loc,
          },
          {
            kind: "return",
            value: {
              kind: "fieldGet",
              obj: narrowNode(ref("b", treeT)),
              className: "Node",
              field: "key",
              type: I64,
              loc,
            },
            loc,
          },
        ],
        loc,
      },
      {
        name: "main",
        params: [],
        returnType: VOID,
        locals: [{ id: "h", name: "h", type: holderT, mutable: false }],
        body: [
          {
            kind: "varDecl",
            localId: "h",
            init: {
              kind: "recordLit",
              type: holderT,
              fields: [
                {
                  name: "node",
                  value: wrapNode({
                    kind: "new",
                    className: "Node",
                    args: [i64(7)],
                    type: nodeT,
                    loc,
                  }),
                },
              ],
              loc,
            },
            loc,
          },
          {
            kind: "exprStmt",
            expr: {
              kind: "libCall",
              fn: "process.stdoutWrite",
              type: BOOL,
              loc,
              args: [
                {
                  kind: "libCall",
                  fn: "int.i64ToString",
                  args: [
                    {
                      kind: "call",
                      callee: "replaceAndRead",
                      args: [ref("h", holderT)],
                      type: I64,
                      loc,
                    },
                    i64(10),
                  ],
                  type: STRING,
                  loc,
                },
              ],
            },
            loc,
          },
        ],
        loc,
      },
    ],
  });

  const dir = mkdtempSync(join(tmpdir(), "scriptc-record-borrow-asan-"));
  try {
    // Without `take: true`: must be rejected at compile time (no dangling borrow).
    const bad = await buildFromIr(
      envelopeOf(makeHolderMod(false), [
        "core-static",
        "classes",
        "records",
        "unions",
        "ints",
        "single-owner",
      ]),
      { outPath: join(dir, "bad"), outDir: dir, sanitize: true },
    );
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.diagnostics.some((d) => d.message.includes("SingleOwner"))).toBe(true);
    }

    // With `take: true`: ownership moves cleanly into `b` and passes under ASan.
    const goodPath = join(dir, "good-san");
    const good = await buildFromIr(
      envelopeOf(makeHolderMod(true), [
        "core-static",
        "classes",
        "records",
        "unions",
        "ints",
        "single-owner",
      ]),
      { outPath: goodPath, outDir: dir, sanitize: true },
    );
    if (!good.ok) throw new Error(JSON.stringify(good.diagnostics, null, 2));
    expect(execFileSync(goodPath, { encoding: "utf8" })).toBe("7");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("invalidated borrowed tree local rejects owned reassignment while owned take local allows reassignment under ASan", async () => {
  const makeMod = (useTake: boolean): IrModule => ({
    irVersion: IR_VERSION,
    sourceFile: loc.file,
    entry: "main",
    classes: [
      {
        name: "Node",
        singleOwner: true,
        fields: [
          { name: "key", type: I64 },
          { name: "left", type: treeT },
        ],
        loc,
      },
    ],
    unions: [{ id: "Tree", arms: [nodeT, NULL_T] }],
    functions: [
      {
        name: "%Node.constructor",
        params: [
          { localId: "this", name: "this", type: nodeT },
          { localId: "k", name: "k", type: I64 },
          { localId: "l", name: "l", type: treeT },
        ],
        returnType: VOID,
        locals: [
          { id: "this", name: "this", type: nodeT, mutable: false },
          { id: "k", name: "k", type: I64, mutable: false },
          { id: "l", name: "l", type: treeT, mutable: false },
        ],
        body: [
          {
            kind: "fieldSet",
            obj: ref("this", nodeT),
            className: "Node",
            field: "key",
            value: ref("k", I64),
            loc,
          },
          {
            kind: "fieldSet",
            obj: ref("this", nodeT),
            className: "Node",
            field: "left",
            value: ref("l", treeT),
            loc,
          },
        ],
        loc,
      },
      {
        name: "reassignAfterInvalidate",
        params: [{ localId: "p", name: "p", type: nodeT }],
        returnType: I64,
        locals: [
          { id: "p", name: "p", type: nodeT, mutable: false },
          { id: "b", name: "b", type: treeT, mutable: true },
        ],
        body: [
          {
            kind: "varDecl",
            localId: "b",
            init: {
              kind: "fieldGet",
              obj: ref("p", nodeT),
              className: "Node",
              field: "left",
              type: treeT,
              ...(useTake ? { take: true as const } : {}),
              loc,
            },
            loc,
          },
          ...(useTake
            ? []
            : [
                {
                  kind: "fieldSet" as const,
                  obj: ref("p", nodeT),
                  className: "Node",
                  field: "left",
                  value: nullTree(),
                  loc,
                },
              ]),
          {
            kind: "assign",
            localId: "b",
            value: wrapNode({
              kind: "new",
              className: "Node",
              args: [i64(77), nullTree()],
              type: nodeT,
              loc,
            }),
            loc,
          },
          {
            kind: "return",
            value: {
              kind: "fieldGet",
              obj: narrowNode(ref("b", treeT)),
              className: "Node",
              field: "key",
              type: I64,
              loc,
            },
            loc,
          },
        ],
        loc,
      },
      {
        name: "main",
        params: [],
        returnType: VOID,
        locals: [{ id: "root", name: "root", type: nodeT, mutable: false }],
        body: [
          {
            kind: "varDecl",
            localId: "root",
            init: {
              kind: "new",
              className: "Node",
              args: [
                i64(1),
                wrapNode({
                  kind: "new",
                  className: "Node",
                  args: [i64(2), nullTree()],
                  type: nodeT,
                  loc,
                }),
              ],
              type: nodeT,
              loc,
            },
            loc,
          },
          {
            kind: "exprStmt",
            expr: {
              kind: "libCall",
              fn: "process.stdoutWrite",
              type: BOOL,
              loc,
              args: [
                {
                  kind: "libCall",
                  fn: "int.i64ToString",
                  args: [
                    {
                      kind: "call",
                      callee: "reassignAfterInvalidate",
                      args: [ref("root", nodeT)],
                      type: I64,
                      loc,
                    },
                    i64(10),
                  ],
                  type: STRING,
                  loc,
                },
              ],
            },
            loc,
          },
        ],
        loc,
      },
    ],
  });

  const dir = mkdtempSync(join(tmpdir(), "scriptc-inv-reassign-asan-"));
  try {
    // Reassigning an owned `new Node(...)` into an invalidated borrowed local must be rejected.
    const bad = await buildFromIr(
      envelopeOf(makeMod(false), ["core-static", "classes", "unions", "ints", "single-owner"]),
      { outPath: join(dir, "bad"), outDir: dir, sanitize: true },
    );
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.diagnostics.some((d) => d.message.includes("SingleOwner"))).toBe(true);
    }

    // Initializing `b` via `take: true` makes it owned so reassignment frees the old node and keeps the new one under ASan.
    const goodPath = join(dir, "good-san");
    const good = await buildFromIr(
      envelopeOf(makeMod(true), ["core-static", "classes", "unions", "ints", "single-owner"]),
      { outPath: goodPath, outDir: dir, sanitize: true },
    );
    if (!good.ok) throw new Error(JSON.stringify(good.diagnostics, null, 2));
    expect(execFileSync(goodPath, { encoding: "utf8" })).toBe("77");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

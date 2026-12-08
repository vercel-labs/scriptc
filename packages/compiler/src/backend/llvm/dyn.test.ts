import { expect, test } from "vitest";
import {
  DYN,
  JSVAL,
  NULL_T,
  STRING,
  VOID,
  typeKey,
  type IrFunction,
  type IrModule,
  type IrStmt,
  type IrType,
} from "../../ir/ir.js";
import { emitLlvmModule } from "./emitter.js";

/** `look(value, key)` boxed as a function value: the box's call thunk
 * converts the second argument to a string and calls the function. With
 * `jsEntry`, the closure also carries its jsval twin body, so the box gets
 * a jsval entry thunk and `convert` a typed callback adapter. */
function boxedFunction(options: { jsEntry?: boolean; convert?: boolean } = {}): IrModule {
  const loc = { file: "boxed-function.ts", start: 0, end: 0 };
  const look: IrType = { kind: "func", params: [DYN, STRING], ret: DYN };
  const twin: IrFunction | null =
    options.jsEntry === true
      ? {
          name: "look%js",
          params: [
            { localId: "value", name: "value", type: JSVAL },
            { localId: "key", name: "key", type: JSVAL },
          ],
          returnType: JSVAL,
          locals: [
            { id: "value", name: "value", type: JSVAL, mutable: false },
            { id: "key", name: "key", type: JSVAL, mutable: false },
          ],
          loc,
          body: [
            { kind: "return", value: { kind: "varRef", localId: "value", type: JSVAL, loc }, loc },
          ],
        }
      : null;
  return {
    irVersion: 17,
    sourceFile: loc.file,
    entry: "main",
    functions: [
      {
        name: "main",
        params: [],
        returnType: VOID,
        locals: [],
        loc,
        body: [
          {
            kind: "exprStmt",
            expr:
              options.convert === true
                ? {
                    kind: "call",
                    callee: "convert",
                    args: [
                      {
                        kind: "dynFrom",
                        value: { kind: "closure", fnName: "look", captures: [], type: look, loc },
                        type: DYN,
                        loc,
                      },
                    ],
                    type: VOID,
                    loc,
                  }
                : {
                    kind: "dynFrom",
                    value: { kind: "closure", fnName: "look", captures: [], type: look, loc },
                    type: DYN,
                    loc,
                  },
            loc,
          },
        ],
      },
      ...(options.convert === true
        ? [
            {
              name: "convert",
              params: [{ localId: "value", name: "value", type: DYN }],
              returnType: VOID,
              locals: [{ id: "value", name: "value", type: DYN, mutable: false }],
              loc,
              body: [
                {
                  kind: "exprStmt" as const,
                  expr: {
                    kind: "dynCheck" as const,
                    value: { kind: "varRef" as const, localId: "value", type: DYN, loc },
                    type: look,
                    loc,
                  },
                  loc,
                },
              ],
            },
          ]
        : []),
      {
        name: "look",
        params: [
          { localId: "value", name: "value", type: DYN },
          { localId: "key", name: "key", type: STRING },
        ],
        returnType: DYN,
        locals: [
          { id: "value", name: "value", type: DYN, mutable: false },
          { id: "key", name: "key", type: STRING, mutable: false },
        ],
        loc,
        ...(twin === null ? {} : { jsEntry: "look%js" }),
        body: [
          { kind: "return", value: { kind: "varRef", localId: "value", type: DYN, loc }, loc },
        ],
      },
      ...(twin === null ? [] : [twin]),
    ],
  };
}

/** The body of the emitted helper whose definition names `symbol`. */
function helperBody(llvm: string, symbol: string): string {
  const body = new RegExp(`^define internal [^\\n]*@${symbol}\\(.*?\\n}`, "ms").exec(llvm)?.[0];
  if (body === undefined) throw new Error(`no helper: ${symbol}`);
  return body;
}

/** A helper's blocks by label. */
function blocksOf(body: string): Map<string, string> {
  const blocks = new Map<string, string>();
  let label = "";
  for (const line of body.split("\n")) {
    const start = /^([\w.]+):$/.exec(line);
    if (start) label = start[1]!;
    else blocks.set(label, `${blocks.get(label) ?? ""}${line}\n`);
  }
  return blocks;
}

/** The call thunk of `look`'s function type: the value its conversion made,
 * the value its call returned, and its blocks by label. */
function callThunk(llvm: string): {
  converted: string;
  returned: string;
  blocks: Map<string, string>;
} {
  const body = helperBody(llvm, "sc_dfk_\\d+");
  const converted = /^ {2}(%\w+) = call ptr @sc_dc_\d+\(/m.exec(body)?.[1];
  const returned = /^ {2}(%\w+) = call ptr %\w+\(ptr %c, /m.exec(body)?.[1];
  if (converted === undefined || returned === undefined) throw new Error(body);
  return { converted, returned, blocks: blocksOf(body) };
}

/** The block a pending test branches to when it is true (`<hint>.u<n>`). */
function bail(blocks: Map<string, string>, hint: string): string {
  const found = [...blocks].filter(([label]) => new RegExp(`^${hint}\\.u\\d+$`).test(label));
  if (found.length !== 1) throw new Error(`${hint}: ${found.length} bail blocks`);
  return found[0]![1];
}

test("a call thunk releases what it converted and what the call returned when it gives up", () => {
  // The pending test is also true once the running context must stop, after
  // a conversion or a call that succeeded: a worker terminating, a shared
  // island shutting down, a host stopping a library context. The values the
  // thunk made are its own there, so both bails release them on every lane;
  // a plain throw leaves NULL, which the release helpers accept.
  for (const workers of [false, true]) {
    const thunk = callThunk(emitLlvmModule({ ...boxedFunction(), workers }));
    const release = `call void @\\w*release\\w*\\(ptr `;
    expect(bail(thunk.blocks, "dfk")).toMatch(
      new RegExp(`${release}${thunk.converted}\\)\\n(.*\\n)* {2}ret ptr null`),
    );
    expect(bail(thunk.blocks, "dfkr")).toMatch(
      new RegExp(`^ {2}${release}${thunk.returned}\\)\\n {2}ret ptr null\\n$`),
    );
  }
});

test("a jsval entry thunk releases the result it converted when it gives up", () => {
  const llvm = emitLlvmModule(boxedFunction({ jsEntry: true }));
  const body = helperBody(llvm, "sc_jt_\\d+");
  // The jsval body's result, the word the entry returns (jsval itself).
  const returned = /^ {2}(%\w+) = call ptr \S+\(ptr %c, /m.exec(body)?.[1];
  expect(returned).toBeDefined();
  const bailBlock = bail(blocksOf(body), "jtr");
  expect(bailBlock).toMatch(new RegExp(`^ {2}call void @\\w*release\\w*\\(ptr ${returned}\\)\\n`));
  expect(bailBlock).toMatch(/ {2}ret ptr inttoptr \(i64 -?\d+ to ptr\)\n$/);
});

test("a typed callback adapter releases the result the call returned when it gives up", () => {
  const llvm = emitLlvmModule(boxedFunction({ convert: true }));
  const body = helperBody(llvm, "sc_dfa_\\d+");
  const returned = /^ {2}(%\w+) = call ptr @scr_dyn_call\(/m.exec(body)?.[1];
  expect(returned).toBeDefined();
  const bailBlock = bail(blocksOf(body), "dfa");
  expect(bailBlock).toMatch(new RegExp(`^ {2}call void @\\w*release\\w*\\(ptr ${returned}\\)\\n`));
  expect(bailBlock).toMatch(/ {2}ret ptr null\n$/);
});

/** `Root` with the subclasses `Sub` (and `Tip` below it) and `Side`, and a
 * conversion of an untyped value to each of `targets`. */
function classConversions(targets: readonly IrType[]): IrModule {
  const loc = { file: "class-conversions.ts", start: 0, end: 0 };
  return {
    irVersion: 17,
    sourceFile: loc.file,
    entry: "main",
    classes: [
      { name: "Root", fields: [], methods: [], loc },
      { name: "Sub", base: "Root", fields: [], methods: [], loc },
      { name: "Tip", base: "Sub", fields: [], methods: [], loc },
      { name: "Side", base: "Root", fields: [], methods: [], loc },
      { name: "Alone", fields: [], methods: [], loc },
    ],
    unions: [{ id: "nullableSub", arms: [NULL_T, { kind: "object", className: "Sub" }] }],
    functions: [
      {
        name: "main",
        params: [],
        returnType: VOID,
        locals: [],
        loc,
        body: [
          {
            kind: "exprStmt",
            expr: {
              kind: "call",
              callee: "convert",
              args: [
                {
                  kind: "dynFrom",
                  value: { kind: "strLit", value: "text", type: STRING, loc },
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
      {
        name: "convert",
        params: [{ localId: "value", name: "value", type: DYN }],
        returnType: VOID,
        locals: [{ id: "value", name: "value", type: DYN, mutable: false }],
        loc,
        body: targets.map((type): IrStmt => ({
          kind: "exprStmt",
          expr: {
            kind: "dynCheck",
            value: { kind: "varRef", localId: "value", type: DYN, loc },
            type,
            loc,
          },
          loc,
        })),
      },
    ],
  };
}

/** The helper whose header comment is `comment`, by its blocks. */
function helperBlocks(llvm: string, comment: string): Map<string, string> {
  const start = llvm.indexOf(`{ ; ${comment}\n`);
  if (start < 0) throw new Error(`no helper: ${comment}`);
  const blocks = new Map<string, string>();
  let label = "";
  for (const line of llvm.slice(start, llvm.indexOf("\n}\n", start)).split("\n").slice(1)) {
    const next = /^([\w.]+):$/.exec(line);
    if (next) label = next[1]!;
    else blocks.set(label, `${blocks.get(label) ?? ""}${line}\n`);
  }
  return blocks;
}

/** The symbol of the type key constant of `className`. */
function classKey(llvm: string, className: string): string {
  const symbol = new RegExp(`^(@sc_cs_\\d+) = .* c"object:${className}\\\\00"$`, "m").exec(llvm);
  if (!symbol) throw new Error(`no key constant of ${className}`);
  return symbol[1]!;
}

test("a conversion to a class accepts a capsule of an ancestor that holds an instance of the class", () => {
  const sub: IrType = { kind: "object", className: "Sub" };
  const llvm = emitLlvmModule(classConversions([{ kind: "union", unionId: "nullableSub" }]));
  const keys = { root: classKey(llvm, "Root"), sub: classKey(llvm, "Sub") };
  const ownKeyTest = `@scr_dyn_typed_ref_is(ptr %d, ptr ${keys.sub},`;
  const tipKeyTest = `@scr_dyn_typed_ref_is(ptr %d, ptr ${classKey(llvm, "Tip")},`;
  const rootKeyTest = `@scr_dyn_typed_ref_is(ptr %d, ptr ${keys.root},`;
  const heldTest = "call zeroext i1 @sc_dh_Sub(ptr %d)\n";
  // The test of an ancestor's capsule, one function per class: the
  // instance's own class decides, with the interval test `instanceof Sub`
  // makes (Sub and Tip are preorder 1, 2).
  expect(llvm).toContain(
    "define internal zeroext i1 @sc_dh_Sub(ptr %d) align 64 noinline cold #0 { ; holds object:Sub\n",
  );
  const held = helperBlocks(llvm, "holds object:Sub");
  const keyed = /br i1 %t\d+, label %(dh\.is\d+), label %(dh\.key\d+)\n$/.exec(held.get("entry")!);
  expect(held.get("entry")).toContain(rootKeyTest);
  expect(keyed).not.toBeNull();
  const instance = held.get(keyed![1]!)!;
  expect(instance).toMatch(/= getelementptr inbounds i8, ptr %d, i64 16 ; ->v\n/);
  expect(instance).toMatch(
    /icmp uge i(32|64) %t\d+, 1\n {2}%t\d+ = icmp ule i(32|64) %t\d+, 2\n {2}(%t\d+) = and i1 %t\d+, %t\d+ ; a Root capsule holds a Sub\n {2}ret i1 \3\n$/,
  );
  // A capsule of no ancestor is refused.
  expect(held.get(keyed![2]!)).toBe("  ret i1 false\n");
  // The matcher, the builder and the union's capsule-first selection of the
  // arm all go on to the one test, each in the block a capsule reaches once
  // no key test accepted it, and each accepts as its own key test does.
  const helpers = [
    {
      helper: "matches object:Sub",
      reached: /^dm\.tr\.mat\d+$/,
      accepts: /^ {2}ret i1 true\n$/,
      refuses: /^ {2}ret i1 false\n$/,
    },
    {
      helper: "check object:Sub",
      reached: /^dc\.tr\.cap\d+$/,
      accepts: /^ {2}%t\d+ = call ptr @scr_dyn_typed_ref_unbox\(ptr %d\)\n {2}ret ptr %t\d+\n$/,
      refuses: /^ {2}%t\d+ = call ptr @scr_dyn_typed_ref_cached_cast\(ptr %d, /,
    },
    {
      helper: "check union:nullableSub",
      reached: /^du\.own\.n\d+$/,
      accepts: /= call ptr @sc_dc_\d+\(ptr %d, ptr %path\)\n/,
      refuses: /^ {2}br label %du\.other\d+\n$/,
    },
  ];
  for (const { helper, reached, accepts, refuses } of helpers) {
    const blocks = helperBlocks(llvm, helper);
    const text = [...blocks].map(([label, body]) => `${label}:\n${body}`).join("");
    // The class itself and its subclass first, as before.
    const own = text.indexOf(ownKeyTest);
    expect(own, helper).toBeGreaterThanOrEqual(0);
    expect(text.indexOf(tipKeyTest), helper).toBeGreaterThan(own);
    expect(text, helper).not.toContain(rootKeyTest);
    // The ancestor's capsule is tested where only a refused capsule comes.
    const [label, asked] = [...blocks].find(([, body]) => body.includes(heldTest))!;
    expect(label, helper).toMatch(reached);
    const decided = /br i1 %t\d+, label %([\w.]+), label %([\w.]+)\n$/.exec(asked);
    expect(decided, helper).not.toBeNull();
    expect(blocks.get(decided![1]!), helper).toMatch(accepts);
    expect(blocks.get(decided![2]!), helper).toMatch(refuses);
  }
  // A sibling's capsule can hold no Sub, and a class of another hierarchy
  // neither: no test names them, so the module has no key of theirs.
  expect(llvm).not.toContain('c"object:Side\\00"');
  expect(llvm).not.toContain('c"object:Alone\\00"');
  expect(llvm).toContain(`; matches ${typeKey(sub)}\n`);
});

test("a conversion to a class without ancestors tests only the class and its subclasses", () => {
  const llvm = emitLlvmModule(
    classConversions([
      { kind: "object", className: "Root" },
      { kind: "object", className: "Alone" },
    ]),
  );
  // No capsule of another class can hold a Root or an Alone: the module has
  // no test of a held instance.
  expect(llvm).not.toContain("@sc_dh_");
  // Root's slot takes a capsule of every class below it by the capsule's key.
  const root = [...helperBlocks(llvm, "check object:Root").values()].join("");
  for (const className of ["Root", "Sub", "Tip", "Side"])
    expect(root).toContain(`@scr_dyn_typed_ref_is(ptr %d, ptr ${classKey(llvm, className)},`);
});

test("the nullish-property TypeError message bails on a concat's RangeError", () => {
  const loc = { file: "dyn-key-get.ts", start: 0, end: 0 };
  const mod: IrModule = {
    irVersion: 17,
    sourceFile: loc.file,
    entry: "main",
    functions: [
      {
        name: "main",
        params: [{ localId: "d", name: "d", type: DYN }],
        returnType: VOID,
        locals: [
          { id: "d", name: "d", type: DYN, mutable: false },
          { id: "k", name: "k", type: STRING, mutable: false },
          { id: "r", name: "r", type: DYN, mutable: true },
        ],
        loc,
        body: [
          {
            kind: "varDecl",
            localId: "k",
            init: { kind: "strLit", value: "x", type: STRING, loc },
            loc,
          },
          {
            kind: "assign",
            localId: "r",
            value: {
              kind: "dynKeyGet",
              value: { kind: "varRef", localId: "d", type: DYN, loc },
              key: { kind: "varRef", localId: "k", type: STRING, loc },
              type: DYN,
              loc,
            },
            loc,
          },
        ],
      },
    ],
  };
  const ir = emitLlvmModule(mod);
  const helper = /^define internal ptr @sc_dyn_key_get[^]*?\n}/m.exec(ir)?.[0] ?? "";
  expect(ir).toContain("Cannot read properties of undefined (reading '");
  // Each concat's result leaves before the next helper runs: on a pending
  // RangeError the message build stops instead of throwing over it.
  expect(helper).toMatch(
    /kg\.msg\.u\d+:\n {2}call void @scr_str_release\(ptr %t\d+\)\n {2}ret ptr null/,
  );
  expect(helper).toMatch(
    /kg\.msg2\.u\d+:\n {2}call void @scr_str_release\(ptr %t\d+\)\n {2}ret ptr null/,
  );
  expect(helper.indexOf("kg.msg.u")).toBeLessThan(helper.indexOf("@scr_throw_error"));
});

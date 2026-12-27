import * as ts from "../../ts7/adapter.js";
import { withoutParenthesesTypeWrappers } from "../../outer-expressions.js";
import { type Lowerer, PoisonError } from "../lowerer.js";
import { locOf } from "../../program.js";
import { webAssemblyDiag } from "../../../diagnostics/diagnostic.js";
import {
  BOOL,
  DYN,
  F64,
  STRING,
  VOID,
  type IrExpr,
  type IrStmt,
  type SrcLoc,
} from "../../../ir/ir.js";
import { dynUndefinedExpr } from "../../../ir/build.js";
import { lowerDynObjectLiteral } from "../expressions/object-literals.js";
import { lowerSpreadArgsCall } from "../call-arguments.js";
import { stdlibGlobalNameOf } from "../surfaces.js";
import { isWebAssemblyType } from "../../type-mapper.js";
import { thenReader } from "../checked-promise-all.js";
import { programMayDefineThenables } from "../thenables.js";

/* The WebAssembly API. scriptc.d.ts declares its types (lib.dom's
 * namespace) and the type mapper gives them the checked-dynamic
 * representation. Modules whose bytes the build sees are translated to
 * native code (wasm/translate.ts) and found at run time by the SHA-256 of
 * their bytes (scr_wasm.c):
 *   - WebAssembly.compile, instantiate and validate calls, new
 *     WebAssembly.Module, Instance, Memory, Table, Global, Tag and
 *     Exception, and WebAssembly.Module.imports, exports and
 *     customSections lower to wasm.* libCalls; members of the values they
 *     produce (exports, memory buffers, globals, tables, an exception's
 *     values and stack) dispatch through the native handles;
 *   - the classes called without `new` throw Node's TypeError once their
 *     arguments evaluated (a call to wasm.newRefusal's function);
 *   - `v instanceof WebAssembly.<Class>` lowers to wasm.is;
 *   - the error classes construct with or without `new` (wasm.errorNew);
 *   - `WebAssembly.<Class>.prototype.<method>` reads the method value Node's
 *     prototype holds (wasm.prototypeMethod); the runtime's handle tables
 *     answer the same value for a member read on an instance.
 *   - compileStreaming and instantiateStreaming lower to the fetch unit's
 *     response checks and body read (scr_wasm_streaming.c), over the same
 *     SHA-256 lookup.
 * Every other reached use of the API value (the classes as values, the
 * streaming functions read as values, Tag and Exception) still fences at its
 * expression with webAssemblyDiag: a build error in TypeScript sources, a
 * located runtime fence in JavaScript ones. typeof needs no value and folds to
 * Node's answer. A lowering marks the lowerer, so the build translates the
 * modules it discovers (lowerToIr). */

/** The classes `wasm.is` answers, by kind. */
const WASM_CLASSES = [
  "Module",
  "Instance",
  "Memory",
  "Table",
  "Global",
  "CompileError",
  "LinkError",
  "RuntimeError",
  "SuspendError",
  // Last, so the kinds of the classes before it do not move for existing
  // programs (`wasm.is` and `wasm.errorNew` carry the index).
  "Suspending",
  "Tag",
  "Exception",
] as const;

/** The global object itself, as `globalThis` or `global` spells it. */
function isGlobalThis(lowerer: Lowerer, expr: ts.Expression): boolean {
  const node = withoutParenthesesTypeWrappers(expr);
  return (
    ts.isIdentifier(node) &&
    (node.text === "globalThis" || node.text === "global") &&
    stdlibGlobalNameOf(lowerer, node) === "globalThis"
  );
}

/** THE WebAssembly namespace value: `WebAssembly`, `globalThis.WebAssembly`
 * or `globalThis["WebAssembly"]` (and the global object reached through a
 * cast, as in `(globalThis as any).WebAssembly`). The fact scan uses this
 * too, so every spelling that lowers the API also arms the buffer registry. */
export function isWebAssemblyGlobal(lowerer: Lowerer, expr: ts.Expression): boolean {
  expr = withoutParenthesesTypeWrappers(expr);
  if (ts.isIdentifier(expr)) {
    return expr.text === "WebAssembly" && stdlibGlobalNameOf(lowerer, expr) === "WebAssembly";
  }
  if (ts.isPropertyAccessExpression(expr)) {
    return expr.name.text === "WebAssembly" && isGlobalThis(lowerer, expr.expression);
  }
  if (ts.isElementAccessExpression(expr)) {
    const key = expr.argumentExpression;
    return (
      (ts.isStringLiteral(key) || ts.isNoSubstitutionTemplateLiteral(key)) &&
      key.text === "WebAssembly" &&
      isGlobalThis(lowerer, expr.expression)
    );
  }
  return false;
}

/** The surface a WebAssembly API expression names ('WebAssembly',
 * 'globalThis.WebAssembly', 'WebAssembly.compile'), or null. A cheap
 * spelling check runs first: almost every expression is rejected without a
 * checker query. */
function webAssemblySurface(lowerer: Lowerer, expr: ts.Expression): string | null {
  // `globalThis as unknown as { WebAssembly: ... }`: the cast's target type
  // names the member, and the value it checks is the global object's
  // WebAssembly (the spelling pi's codemode uses).
  if (
    (ts.isAsExpression(expr) || ts.isTypeAssertion(expr)) &&
    isGlobalThis(lowerer, expr.expression)
  ) {
    const target = lowerer.checker.getTypeAtLocation(expr.type);
    const member = lowerer.checker.getPropertyOfType(target, "WebAssembly");
    // A target built from `typeof globalThis` (`typeof globalThis & { key?: T }`)
    // inherits the global's own WebAssembly declaration: that cast names the
    // whole global object, whose other properties stay readable and writable.
    const globalMember = lowerer.checker.getPropertyOfType(
      lowerer.typeOf(withoutParenthesesTypeWrappers(expr.expression)),
      "WebAssembly",
    );
    return member !== undefined && member !== globalMember ? "globalThis.WebAssembly" : null;
  }
  const node = withoutParenthesesTypeWrappers(expr);
  if (ts.isIdentifier(node)) {
    return node.text === "WebAssembly" && isWebAssemblyGlobal(lowerer, node) ? "WebAssembly" : null;
  }
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
    if (isWebAssemblyGlobal(lowerer, node)) return "globalThis.WebAssembly";
    const names: string[] = [];
    let current: ts.PropertyAccessExpression | ts.ElementAccessExpression = node;
    for (;;) {
      const name = literalMemberName(current);
      if (name === null) return null;
      names.unshift(name);
      const receiver = withoutParenthesesTypeWrappers(current.expression);
      if (ts.isPropertyAccessExpression(receiver) || ts.isElementAccessExpression(receiver)) {
        if (isWebAssemblyGlobal(lowerer, receiver)) return `WebAssembly.${names.join(".")}`;
        current = receiver;
        continue;
      }
      return ts.isIdentifier(receiver) &&
        receiver.text === "WebAssembly" &&
        isWebAssemblyGlobal(lowerer, receiver)
        ? `WebAssembly.${names.join(".")}`
        : null;
    }
  }
  return null;
}

/** The member a property read or a literal element key names, or null when
 * the key is computed or holds a dot, which no dotted surface spells. */
function literalMemberName(expr: ts.Expression): string | null {
  const node = withoutParenthesesTypeWrappers(expr);
  if (ts.isPropertyAccessExpression(node))
    return node.questionDotToken === undefined ? node.name.text : null;
  if (ts.isElementAccessExpression(node) && node.questionDotToken === undefined) {
    const key = node.argumentExpression;
    if (!ts.isStringLiteral(key) && !ts.isNoSubstitutionTemplateLiteral(key)) return null;
    return key.text.includes(".") ? null : key.text;
  }
  return null;
}

/** The prototype methods a WebAssembly class answers as function values, in
 * the runtime's per-class method numbering. Null for a class that answers
 * none: a module's `imports`, `exports` and `customSections` are static
 * functions, and an instance's `exports` is a reader. */
function webAssemblyPrototypeMethods(cls: string): readonly string[] | null {
  switch (cls) {
    case "Memory":
      return ["grow"];
    case "Table":
      return ["get", "set", "grow"];
    case "Global":
      return ["valueOf"];
    default:
      return null;
  }
}

/** The prototype method `surface` names (`WebAssembly.Memory.prototype.grow`),
 * as the class kind and method number the runtime numbers it by. Null for
 * anything else, including every other member of a prototype. */
function webAssemblyPrototypeMethod(
  surface: string | null,
): { kind: number; method: number } | null {
  if (surface === null || !surface.startsWith("WebAssembly.")) return null;
  const parts = surface.slice("WebAssembly.".length).split(".");
  if (parts.length !== 3 || parts[1] !== "prototype") return null;
  const methods = webAssemblyPrototypeMethods(parts[0]!);
  if (methods === null) return null;
  const method = methods.indexOf(parts[2]!);
  if (method < 0) return null;
  return { kind: WASM_CLASSES.indexOf(parts[0] as (typeof WASM_CLASSES)[number]), method };
}

/** Fences a reached use of the WebAssembly API. `prefix` qualifies a
 * construction ('new '). Returns normally when `expr` is anything else, and
 * for a member read off a prototype method value (`....valueOf.call`), which
 * is an ordinary operation on that value. */
export function refuseWebAssemblyUse(lowerer: Lowerer, expr: ts.Expression, prefix = ""): void {
  const surface = webAssemblySurface(lowerer, expr);
  if (surface === null) return;
  const node = withoutParenthesesTypeWrappers(expr);
  if (
    (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
    webAssemblyPrototypeMethod(webAssemblySurface(lowerer, node.expression)) !== null
  )
    return;
  lowerer.pushDiag(webAssemblyDiag(`${prefix}${surface}`, locOf(expr)));
  throw new PoisonError();
}

/** `typeof WebAssembly` is "object" and `typeof WebAssembly.<member>` is
 * "function" for every member the namespace declares, as in Node. The
 * operand is an effect-free global read, so nothing else evaluates. */
export function lowerWebAssemblyTypeof(lowerer: Lowerer, operand: ts.Expression): IrExpr | null {
  const surface = webAssemblySurface(lowerer, operand);
  if (surface === null) return null;
  const loc = locOf(operand);
  if (surface === "WebAssembly" || surface === "globalThis.WebAssembly") {
    return { kind: "strLit", value: "object", type: STRING, loc };
  }
  const t = lowerer.typeOf(operand);
  if (
    lowerer.checker.getCallSignatures(t).length > 0 ||
    lowerer.checker.getConstructSignatures(t).length > 0
  ) {
    return { kind: "strLit", value: "function", type: STRING, loc };
  }
  return null;
}

/** The member `WebAssembly.<member>` names (any spelling of the namespace),
 * or null. */
function webAssemblyMember(lowerer: Lowerer, expr: ts.Expression): string | null {
  const surface = webAssemblySurface(lowerer, expr);
  if (surface === null || !surface.startsWith("WebAssembly.")) return null;
  const member = surface.slice("WebAssembly.".length);
  return member.includes(".") ? null : member;
}

function lowerArg(lowerer: Lowerer, arg: ts.Expression): IrExpr {
  return ts.isObjectLiteralExpression(arg)
    ? lowerDynObjectLiteral(lowerer, arg)
    : lowerer.lowerExprExpecting(arg, DYN);
}

/** An argument whose evaluation has no effect: a literal, a plain
 * identifier, or an empty object or array literal. */
function isInert(arg: ts.Expression): boolean {
  const node = withoutParenthesesTypeWrappers(arg);
  if (ts.isObjectLiteralExpression(node)) return node.properties.nodes.length === 0;
  if (ts.isArrayLiteralExpression(node)) return node.elements.nodes.length === 0;
  return (
    ts.isIdentifier(node) ||
    ts.isNumericLiteral(node) ||
    node.kind === ts.SyntaxKind.BigIntLiteral ||
    ts.isStringLiteral(node) ||
    ts.isNoSubstitutionTemplateLiteral(node) ||
    node.kind === ts.SyntaxKind.NullKeyword ||
    node.kind === ts.SyntaxKind.TrueKeyword ||
    node.kind === ts.SyntaxKind.FalseKeyword
  );
}

/** The arguments, padded with undefined to `count`. Extra arguments are
 * ignored, as the API ignores them, when evaluating them has no effect;
 * null for spreads or other extra arguments (they stay refused). */
function lowerArgs(
  lowerer: Lowerer,
  args: readonly ts.Expression[],
  count: number,
  loc: IrExpr["loc"],
): IrExpr[] | null {
  if (args.some(ts.isSpreadElement)) return null;
  if (args.length > count) {
    if (!args.slice(count).every(isInert)) return null;
    args = args.slice(0, count);
  }
  const out = args.map((arg) => lowerArg(lowerer, arg));
  while (out.length < count) out.push(dynUndefinedExpr(loc));
  return out;
}

function errorNew(member: string, args: IrExpr[], loc: IrExpr["loc"]): IrExpr {
  const kind = (WASM_CLASSES as readonly string[]).indexOf(member);
  return {
    kind: "libCall",
    fn: "wasm.errorNew",
    args: [{ kind: "numLit", value: kind, type: F64, loc }, args[0]!, args[1]!],
    type: DYN,
    loc,
  };
}

/** The classes that require `new`, in wasm.newRefusal's numbering.
 * Suspending is last because the default build does not carry its name. */
const NEW_ONLY = [
  "Module",
  "Instance",
  "Memory",
  "Table",
  "Global",
  "Tag",
  "Exception",
  "Suspending",
];

/** `WebAssembly.Module.imports(module)`, `exports(module)` and
 * `customSections(module, name)`. Their results are arrays of descriptors
 * or ArrayBuffers built as checked-dynamic values, then taken into the
 * call's own type. Null for anything else. */
function lowerModuleStatic(lowerer: Lowerer, call: ts.CallExpression): IrExpr | null {
  const surface = webAssemblySurface(lowerer, call.expression);
  const name = surface?.startsWith("WebAssembly.Module.")
    ? surface.slice("WebAssembly.Module.".length)
    : null;
  if (name !== "imports" && name !== "exports" && name !== "customSections") return null;
  const loc = locOf(call);
  const args = lowerArgs(lowerer, call.arguments.nodes, name === "customSections" ? 2 : 1, loc);
  if (args === null) return null;
  lowerer.usesWebAssembly = true;
  if (name === "customSections") lowerer.usesWasmCustomSections = true;
  const fn =
    name === "imports"
      ? "wasm.moduleImports"
      : name === "exports"
        ? "wasm.moduleExports"
        : "wasm.moduleCustomSections";
  const result: IrExpr = { kind: "libCall", fn, args, type: DYN, loc };
  return lowerer.coerceInto(call, result, lowerer.irTypeOf(call));
}

/** `WebAssembly.<Class>.prototype.<method>(args)` called directly: Node calls
 * the method value with the prototype object as its receiver, whose receiver
 * check throws after the arguments evaluate. Null for anything else. */
function lowerWebAssemblyPrototypeCall(lowerer: Lowerer, call: ts.CallExpression): IrExpr | null {
  const method = webAssemblyPrototypeMethod(webAssemblySurface(lowerer, call.expression));
  if (method === null || call.arguments.nodes.some(ts.isSpreadElement)) return null;
  const callee = lowerWebAssemblyValue(lowerer, call.expression);
  if (callee === null) return null;
  const loc = locOf(call);
  const args = call.arguments.nodes.map((arg) => lowerer.lowerExprExpecting(arg, DYN));
  return {
    kind: "dynCall",
    callee,
    calleeName: ts.getTextOfNode(call.expression),
    args,
    type: DYN,
    loc,
  };
}

/** `WebAssembly.compile(bytes)`, `WebAssembly.instantiate(source,
 * imports?)`, `WebAssembly.validate(bytes)`, `WebAssembly.promising(fn)`,
 * a prototype method called directly, the error classes called without
 * `new`, the other classes called without `new` (a TypeError), and Module's
 * static functions. Null for anything else. */
export function lowerWebAssemblyCall(lowerer: Lowerer, call: ts.CallExpression): IrExpr | null {
  if (call.questionDotToken) return null;
  const prototypeCall = lowerWebAssemblyPrototypeCall(lowerer, call);
  if (prototypeCall !== null) return prototypeCall;
  const member = webAssemblyMember(lowerer, call.expression);
  if (member === null) return lowerModuleStatic(lowerer, call);
  const loc = locOf(call);
  const newOnly = NEW_ONLY.indexOf(member);
  if (newOnly >= 0) {
    lowerer.usesWebAssembly = true;
    const callee: IrExpr = {
      kind: "libCall",
      fn: "wasm.newRefusal",
      args: [{ kind: "numLit", value: newOnly, type: F64, loc }],
      type: DYN,
      loc,
    };
    const calleeName = ts.getTextOfNode(call.expression);
    if (call.arguments.nodes.some((arg) => ts.isSpreadElement(arg))) {
      const spread = lowerSpreadArgsCall(lowerer, call, callee, loc);
      if (spread === null || spread.kind !== "dynCall") return null;
      return { ...spread, calleeName };
    }
    return {
      kind: "dynCall",
      callee,
      calleeName,
      args: call.arguments.nodes.map((arg) => lowerer.lowerExprExpecting(arg, DYN)),
      type: DYN,
      loc,
    };
  }
  if (member === "promising") {
    const args = lowerArgs(lowerer, call.arguments.nodes, 1, loc);
    if (args === null) return null;
    lowerer.usesWebAssembly = true;
    return { kind: "libCall", fn: "wasm.promising", args: [args[0]!], type: DYN, loc };
  }
  if (member === "compileStreaming" || member === "instantiateStreaming") {
    const args = lowerArgs(
      lowerer,
      call.arguments.nodes,
      member === "compileStreaming" ? 1 : 2,
      loc,
    );
    if (args === null) return null;
    lowerer.usesWebAssembly = true;
    return {
      kind: "libCall",
      fn: member === "compileStreaming" ? "wasm.compileStreaming" : "wasm.instantiateStreaming",
      args,
      type: { kind: "promise", inner: DYN },
      loc,
    };
  }
  const isError =
    member === "CompileError" ||
    member === "LinkError" ||
    member === "RuntimeError" ||
    member === "SuspendError";
  if (member !== "compile" && member !== "instantiate" && member !== "validate" && !isError)
    return null;
  const used = member === "instantiate" || isError ? 2 : 1;
  const args = lowerArgs(lowerer, call.arguments.nodes, used, loc);
  if (args === null) return null;
  lowerer.usesWebAssembly = true;
  let result: IrExpr;
  if (isError) result = errorNew(member, args, loc);
  else if (member === "validate")
    result = { kind: "libCall", fn: "wasm.validate", args: [args[0]!], type: BOOL, loc };
  else if (member === "compile")
    result = {
      kind: "libCall",
      fn: "wasm.compile",
      args: [args[0]!],
      type: { kind: "promise", inner: DYN },
      loc,
    };
  else
    result = {
      kind: "libCall",
      fn: "wasm.instantiate",
      args: [args[0]!, args[1]!],
      type: { kind: "promise", inner: DYN },
      loc,
    };
  return result;
}

/** `new WebAssembly.Module(bytes)`, `new WebAssembly.Instance(module,
 * imports?)`, `new WebAssembly.Memory(descriptor)`, `new
 * WebAssembly.Table(descriptor, value?)`, `new
 * WebAssembly.Global(descriptor, value?)`, `new WebAssembly.Tag(type)`,
 * `new WebAssembly.Exception(tag, values, options?)`, `new
 * WebAssembly.Suspending(fn)` and the error classes. Null for anything
 * else. */
export function lowerWebAssemblyNew(lowerer: Lowerer, expr: ts.NewExpression): IrExpr | null {
  const member = webAssemblyMember(lowerer, expr.expression);
  if (member === null) return null;
  const isError =
    member === "CompileError" ||
    member === "LinkError" ||
    member === "RuntimeError" ||
    member === "SuspendError";
  if (!NEW_ONLY.includes(member) && !isError && member !== "promising") return null;
  const loc = locOf(expr);
  if (member === "promising") {
    // `new WebAssembly.promising(fn)` evaluates fn, then throws Node's
    // "not a constructor" TypeError.
    const args = lowerArgs(lowerer, expr.arguments?.nodes ?? [], 1, loc);
    if (args === null) return null;
    lowerer.usesWebAssembly = true;
    return { kind: "libCall", fn: "wasm.notConstructor", args: [args[0]!], type: DYN, loc };
  }
  const used =
    member === "Module" || member === "Memory" || member === "Tag" || member === "Suspending"
      ? 1
      : member === "Exception"
        ? 3
        : 2;
  const args = lowerArgs(lowerer, expr.arguments?.nodes ?? [], used, loc);
  if (args === null) return null;
  lowerer.usesWebAssembly = true;
  let result: IrExpr;
  if (isError) result = errorNew(member, args, loc);
  else if (member === "Suspending") {
    const reader = programMayDefineThenables(lowerer)
      ? thenReader(lowerer, loc)
      : dynUndefinedExpr(loc);
    result = {
      kind: "libCall",
      fn: "wasm.suspendingNew",
      args: [args[0]!, reader],
      type: DYN,
      loc,
    };
  } else if (member === "Module")
    result = { kind: "libCall", fn: "wasm.moduleNew", args: [args[0]!], type: DYN, loc };
  else if (member === "Memory")
    result = { kind: "libCall", fn: "wasm.memoryNew", args: [args[0]!], type: DYN, loc };
  else if (member === "Table")
    result = { kind: "libCall", fn: "wasm.tableNew", args: [args[0]!, args[1]!], type: DYN, loc };
  else if (member === "Global")
    result = { kind: "libCall", fn: "wasm.globalNew", args: [args[0]!, args[1]!], type: DYN, loc };
  else if (member === "Tag")
    result = { kind: "libCall", fn: "wasm.tagNew", args: [args[0]!], type: DYN, loc };
  else if (member === "Exception")
    result = {
      kind: "libCall",
      fn: "wasm.exceptionNew",
      args: [args[0]!, args[1]!, args[2]!],
      type: DYN,
      loc,
    };
  else
    result = {
      kind: "libCall",
      fn: "wasm.instanceNew",
      args: [args[0]!, args[1]!],
      type: DYN,
      loc,
    };
  return result;
}

/** `v instanceof WebAssembly.<Class>`. Null for anything else. */
export function lowerWebAssemblyInstanceof(
  lowerer: Lowerer,
  expr: ts.BinaryExpression,
): IrExpr | null {
  const member = webAssemblyMember(lowerer, expr.right);
  if (member === null) return null;
  const kind = (WASM_CLASSES as readonly string[]).indexOf(member);
  if (kind < 0) return null;
  const loc = locOf(expr);
  lowerer.usesWebAssembly = true;
  const value = lowerer.coerceInto(expr.left, lowerer.lowerExpr(expr.left), DYN);
  return {
    kind: "libCall",
    fn: "wasm.is",
    args: [value, { kind: "numLit", value: kind, type: F64, loc }],
    type: BOOL,
    loc,
  };
}

/** WebAssembly API values: `WebAssembly.compile`, `instantiate`,
 * `validate` and `promising` read as functions, the prototype methods
 * (`WebAssembly.Memory.prototype.grow`), the namespace itself
 * (`WebAssembly`, `globalThis.WebAssembly`), and the global object cast to a
 * type with a `WebAssembly` member (pi codemode's spelling). Null for
 * anything else, which refuseWebAssemblyUse then fences. */
export function lowerWebAssemblyValue(lowerer: Lowerer, expr: ts.Expression): IrExpr | null {
  const surface = webAssemblySurface(lowerer, expr);
  if (surface === null) return null;
  const loc = locOf(expr);
  const node = withoutParenthesesTypeWrappers(expr);
  const fn = (name: string, args: IrExpr[]): IrExpr => {
    lowerer.usesWebAssembly = true;
    return { kind: "libCall", fn: name as "wasm.namespace", args, type: DYN, loc };
  };
  if (surface === "globalThis.WebAssembly") {
    // The cast spelling names the global object, not its member.
    const cast =
      (ts.isAsExpression(expr) || ts.isTypeAssertion(expr)) &&
      isGlobalThis(lowerer, expr.expression);
    return cast ? fn("wasm.globalView", []) : fn("wasm.namespace", []);
  }
  if (surface === "WebAssembly") return fn("wasm.namespace", []);
  const method = webAssemblyPrototypeMethod(surface);
  if (method !== null)
    return fn("wasm.prototypeMethod", [
      { kind: "numLit", value: method.kind, type: F64, loc },
      { kind: "numLit", value: method.method, type: F64, loc },
    ]);
  const index = [
    "WebAssembly.compile",
    "WebAssembly.instantiate",
    "WebAssembly.validate",
    "WebAssembly.promising",
    "WebAssembly.Suspending",
    "WebAssembly.SuspendError",
  ].indexOf(surface);
  if (index < 0 || !ts.isPropertyAccessExpression(node)) return null;
  return fn("wasm.function", [{ kind: "numLit", value: index, type: F64, loc }]);
}

/** The startup registration of the program's class-thenable reader for
 * WebAssembly.Suspending wrappers built from the constructor value: such a
 * wrapper carries no reader of its own, and the promise an import returns
 * must still adopt a class instance's inherited `then`. A program that uses
 * the WebAssembly API and whose classes can define `then` registers it, so
 * every spelling of the constructor value — a namespace member read, a local
 * that holds the namespace, an element access — is covered without the
 * lowering having to recognize the site. The runtime keeps the reader in the
 * thread's own slot and frees it when that thread exits, so the registration
 * runs once per script thread: the main thread's program prologue and, for a
 * worker, its startup branch (buildMain). Programs without one of the two
 * facts emit nothing. */
export function wasmSuspendingReaderPrelude(lowerer: Lowerer, loc: SrcLoc): IrStmt[] {
  if (!lowerer.usesWebAssembly || !programMayDefineThenables(lowerer)) return [];
  return [
    {
      kind: "exprStmt",
      expr: {
        kind: "libCall",
        fn: "wasm.setSuspendingReader",
        args: [thenReader(lowerer, loc)],
        type: VOID,
        loc,
      },
      loc,
    },
  ];
}

/** `global.valueOf()` on a receiver typed as a WebAssembly value: a
 * Global answers its value (the generic dyn.valueOf answers the object
 * itself for native handles other than Date). Null for other receivers. */
export function lowerWebAssemblyValueOf(
  lowerer: Lowerer,
  receiver: ts.Expression,
  recv: IrExpr,
  loc: IrExpr["loc"],
): IrExpr | null {
  const ctx = {
    checker: lowerer.checker,
    isStdlibFile: (sf: ts.SourceFile) => lowerer.isStdlibFile(sf),
    symbolProvenance: lowerer.symbolProvenance,
    verifySymbolProvenance: lowerer.verifySymbolProvenance,
  };
  if (!isWebAssemblyType(lowerer.typeOf(receiver), ctx)) return null;
  lowerer.usesWebAssembly = true;
  return { kind: "libCall", fn: "wasm.valueOf", args: [recv], type: DYN, loc };
}
